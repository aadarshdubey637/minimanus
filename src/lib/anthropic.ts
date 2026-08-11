import Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, StepStatus } from './supabase/database.types';

export const anthropic = new Anthropic();

/**
 * Sonnet 5 rather than Opus 5: near-Opus quality on this kind of plan-and-delegate
 * work at roughly a third of the latency, which is what the streaming UI lives or
 * dies by. Adaptive thinking is on by default here — leave it on. Turning it off
 * on the 5-series lets a tool call come back as plain prose, and a `research`
 * call that never runs looks exactly like one that found nothing.
 */
export const MODEL = 'claude-sonnet-5';

/**
 * What a run needs in order to persist itself: the caller's own Supabase client
 * (so RLS applies) and the row it is writing into.
 */
export interface RunContext {
  supabase: SupabaseClient<Database>;
  userId: string;
  taskId: string;
}

/**
 * Events the agents emit. `step.id` is stable across a step's running -> done
 * transition, which is what lets both the reducer and the database update the
 * right row instead of guessing.
 *
 * These are internal: `file` carries a storage path, and the route swaps it for
 * a URL before the browser sees it. See `ClientEvent` in `types.ts`.
 */
export type AgentEvent =
  | { type: 'step'; id: string; agent: string; label: string; status: StepStatus }
  /** Live progress line under a running step. */
  | { type: 'detail'; id: string; text: string }
  | { type: 'token'; text: string }
  | { type: 'source'; title: string; url: string }
  | { type: 'file'; name: string; path: string; bytes: number }
  | { type: 'error'; message: string }
  | { type: 'done' };
