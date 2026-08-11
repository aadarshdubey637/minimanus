import Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { kindOf, type AttachmentRef } from '../attachments';
import { FILES_BUCKET, type Database, type Json } from '../supabase/database.types';

/**
 * Conversation history, in the two shapes it needs to exist in.
 *
 * **Live** is what the Messages API sees: attachments inlined as base64.
 * **Stored** is what goes in `tasks.history`: the same array, but every
 * attachment block replaced by a small `attachment_ref` placeholder. A 10 MB
 * PDF would otherwise be re-serialized into Postgres on every turn.
 */

interface AttachmentPlaceholder {
  type: 'attachment_ref';
  ref: AttachmentRef;
}

export type StoredBlock = Anthropic.ContentBlockParam | AttachmentPlaceholder;

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: StoredBlock[];
}

type Client = SupabaseClient<Database>;

/** Reads one attachment out of Storage and wraps it in the right block type. */
async function attachmentBlock(
  ref: AttachmentRef,
  supabase: Client,
): Promise<Anthropic.ContentBlockParam> {
  const { data, error } = await supabase.storage.from(FILES_BUCKET).download(ref.path);
  if (error || !data) {
    throw new Error(`Could not read the attachment "${ref.name}": ${error?.message ?? 'missing'}`);
  }
  const buffer = Buffer.from(await data.arrayBuffer());

  switch (kindOf(ref.mime)) {
    case 'image':
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: ref.mime as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
          data: buffer.toString('base64'),
        },
      };
    case 'pdf':
      return {
        type: 'document',
        title: ref.name,
        source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') },
      };
    default:
      // Plain text goes in as text rather than base64 — cheaper and readable.
      return {
        type: 'document',
        title: ref.name,
        source: { type: 'text', media_type: 'text/plain', data: buffer.toString('utf8') },
      };
  }
}

/** `Intl` throws on an unknown zone, and the zone arrives from the browser. */
function usableZone(timeZone: string | undefined): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/**
 * Stamps the turn with the real date.
 *
 * The model has no clock, and left to itself it will send the researcher to
 * look today's date up on the web — which returns whatever a crawler last
 * indexed, not today. So tell it outright.
 *
 * This rides in the user turn rather than the system prompt on purpose: the
 * system prompt renders ahead of the entire conversation, so a timestamp there
 * would change the cached prefix on every single request.
 */
export function dateContext(timeZone?: string): string {
  const zone = usableZone(timeZone);
  const stamp = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date());
  return `<context>Current date and time: ${stamp} (${zone}). This is authoritative — never search the web for the current date.</context>`;
}

/** Builds one user turn in both shapes at once. */
export async function buildUserTurn(
  prompt: string,
  refs: AttachmentRef[],
  supabase: Client,
  timeZone?: string,
): Promise<{ live: Anthropic.MessageParam; stored: StoredMessage }> {
  const live: Anthropic.ContentBlockParam[] = [];
  const stored: StoredBlock[] = [];

  for (const ref of refs) {
    if (!kindOf(ref.mime)) continue;
    live.push(await attachmentBlock(ref, supabase));
    stored.push({ type: 'attachment_ref', ref });
  }

  // Images carry no title, so name every attachment once in prose. The date
  // stamp is part of the stored text too, so replaying history is byte-identical
  // (cache stays valid) and each past turn keeps the time it was actually asked.
  const named = refs.length
    ? `The user attached ${refs.length === 1 ? 'this file' : 'these files'}: ${refs
        .map((r) => r.name)
        .join(', ')}.\n\n${prompt}`
    : prompt;
  const text = `${dateContext(timeZone)}\n\n${named}`;

  const textBlock: Anthropic.ContentBlockParam = { type: 'text', text };
  live.push(textBlock);
  stored.push(textBlock);

  return { live: { role: 'user', content: live }, stored: { role: 'user', content: stored } };
}

/**
 * Expands stored history back into something the API will accept.
 *
 * Also returns the original stored form of every message that contained a
 * placeholder, keyed by index — `dehydrate` puts those back rather than trying
 * to reverse a base64 blob into a reference.
 */
export async function hydrate(
  stored: StoredMessage[],
  supabase: Client,
): Promise<{ messages: Anthropic.MessageParam[]; overrides: Map<number, StoredMessage> }> {
  const messages: Anthropic.MessageParam[] = [];
  const overrides = new Map<number, StoredMessage>();

  for (const [i, message] of stored.entries()) {
    if (!message.content.some((b) => b.type === 'attachment_ref')) {
      messages.push(message as Anthropic.MessageParam);
      continue;
    }

    overrides.set(i, message);
    const content: Anthropic.ContentBlockParam[] = [];
    for (const block of message.content) {
      content.push(
        block.type === 'attachment_ref'
          ? await attachmentBlock(block.ref, supabase)
          : (block as Anthropic.ContentBlockParam),
      );
    }
    messages.push({ role: message.role, content });
  }

  return { messages, overrides };
}

/** Inverse of `hydrate` — safe to store, and cheap. */
export function dehydrate(
  messages: Anthropic.MessageParam[],
  overrides: Map<number, StoredMessage>,
): Json {
  return messages.map((m, i) => overrides.get(i) ?? m) as unknown as Json;
}

/** `tasks.history` is untyped jsonb; treat anything unexpected as empty. */
export function parseHistory(value: unknown): StoredMessage[] {
  return Array.isArray(value) ? (value as StoredMessage[]) : [];
}

/**
 * Moves the single prompt-cache breakpoint to the end of the conversation.
 *
 * One breakpoint caches the whole prefix, which is what a growing thread wants;
 * marking every turn would blow past the four-breakpoint limit after four
 * follow-ups.
 */
export function markCacheBreakpoint(messages: Anthropic.MessageParam[]) {
  for (const message of messages) {
    if (typeof message.content === 'string') continue;
    for (const block of message.content) {
      if ('cache_control' in block) delete (block as { cache_control?: unknown }).cache_control;
    }
  }

  const last = messages[messages.length - 1];
  if (!last || typeof last.content === 'string' || !last.content.length) return;

  const block = last.content[last.content.length - 1] as { cache_control?: unknown };
  block.cache_control = { type: 'ephemeral' };
}
