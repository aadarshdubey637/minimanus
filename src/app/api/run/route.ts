import { run } from '@/lib/agents/orchestrator';
import { buildUserTurn, dehydrate, hydrate, parseHistory } from '@/lib/agents/history';
import { isOwnUploadPath, validate, type AttachmentRef } from '@/lib/attachments';
import { RunStore } from '@/lib/db/run-store';
import { supabaseServer } from '@/lib/supabase/server';
import type { Attachment, ClientEvent } from '@/lib/types';
import type { TaskStatus } from '@/lib/supabase/database.types';

export const runtime = 'nodejs';
// Vercel's Hobby ceiling. Asking for more than the plan allows fails the
// deployment outright, so this cannot simply be raised. Ignored entirely when
// self-hosted from the Dockerfile, where nothing caps a run.
export const maxDuration = 300;

export async function POST(req: Request) {
  const {
    prompt,
    attachments = [],
    taskId,
    timeZone,
  } = (await req.json()) as {
    prompt?: string;
    attachments?: AttachmentRef[];
    taskId?: string;
    /** IANA zone from the browser, so "today" means the user's today. */
    timeZone?: string;
  };

  if (!prompt?.trim()) {
    return Response.json({ error: 'prompt is required' }, { status: 400 });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: 'ANTHROPIC_API_KEY is not set. Add it to .env.local and restart.' },
      { status: 500 },
    );
  }

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return Response.json({ error: 'Not signed in.' }, { status: 401 });
  }

  // The browser validated these too, but it is not the one that gets to decide.
  const invalid = validate(attachments.map((a) => ({ name: a.name, size: a.bytes, type: a.mime })));
  if (invalid) {
    return Response.json({ error: invalid }, { status: 400 });
  }
  if (attachments.some((a) => !isOwnUploadPath(a.path, user.id))) {
    return Response.json({ error: 'Attachment path is not yours.' }, { status: 403 });
  }

  // Either continue an existing thread or open a new one. RLS is what stops a
  // caller from appending a turn to someone else's task — a foreign id simply
  // returns no row.
  let task: { id: string; created_at: string; history: unknown };
  let turnIndex = 0;

  if (taskId) {
    const { data: existing } = await supabase
      .from('tasks')
      .select('id, created_at, history')
      .eq('id', taskId)
      .maybeSingle();

    if (!existing) {
      return Response.json({ error: 'That task does not exist.' }, { status: 404 });
    }
    task = existing;

    const { data: last } = await supabase
      .from('task_turns')
      .select('turn')
      .eq('task_id', taskId)
      .order('turn', { ascending: false })
      .limit(1)
      .maybeSingle();

    turnIndex = (last?.turn ?? -1) + 1;
  } else {
    const { data: created, error: insertError } = await supabase
      .from('tasks')
      .insert({ user_id: user.id, prompt: prompt.trim() })
      .select('id, created_at, history')
      .single();

    if (insertError || !created) {
      return Response.json(
        { error: `Could not create the task: ${insertError?.message ?? 'unknown error'}` },
        { status: 500 },
      );
    }
    task = created;
  }

  const store = new RunStore(supabase, task.id, turnIndex);

  // Everything here can fail, and all of it has to succeed before a single
  // token is streamed — so it happens before the response body opens, where a
  // plain JSON error is still possible.
  let saved: Attachment[];
  let messages: Awaited<ReturnType<typeof hydrate>>['messages'];
  let overrides: Awaited<ReturnType<typeof hydrate>>['overrides'];
  try {
    await store.openTurn(prompt.trim());
    saved = await store.attachments(attachments);

    ({ messages, overrides } = await hydrate(parseHistory(task.history), supabase));
    const { live, stored } = await buildUserTurn(
      prompt.trim(),
      attachments,
      supabase,
      timeZone,
    );
    messages.push(live);
    overrides.set(messages.length - 1, stored);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await store.finish('error', message);
    return Response.json({ error: message }, { status: 500 });
  }

  // Mark the thread live for the stale-run sweeper.
  await supabase.from('tasks').update({ status: 'running', error: null }).eq('id', task.id);

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let open = true;

      const send = (data: ClientEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Client went away. Keep going so the database still gets the result.
          open = false;
        }
      };

      let status: TaskStatus = 'done';
      let failure: string | null = null;

      // Announce the real rows first, so the client swaps its draft ids and its
      // optimistic attachments for persisted ones.
      send({
        type: 'turn',
        taskId: task.id,
        turn: turnIndex,
        createdAt: task.created_at,
        attachments: saved,
      });

      try {
        for await (const event of run(messages, {
          supabase,
          userId: user.id,
          taskId: task.id,
        })) {
          switch (event.type) {
            case 'step':
              await store.step(event.id, event.agent, event.label, event.status);
              send(event);
              break;

            case 'token':
              store.token(event.text);
              send(event);
              break;

            case 'source':
              await store.source(event.title, event.url);
              send(event);
              break;

            case 'file': {
              // The row id is the download URL, so the file row has to exist
              // before the browser is told about it.
              const fileId = await store.file(event.name, event.path, event.bytes);
              if (fileId) {
                send({ type: 'file', name: event.name, url: `/api/files/${fileId}` });
              } else {
                // Uploaded but unrecorded, so there is no id to download it by.
                status = 'error';
                failure = `${event.name} was generated but could not be saved to your library.`;
                send({ type: 'error', message: failure });
              }
              break;
            }

            case 'error':
              status = 'error';
              failure = event.message;
              send(event);
              break;

            // Transient — the step row already records what ran, so this only
            // needs to reach the browser.
            case 'detail':
              send(event);
              break;

            case 'done':
              break;
          }
        }
      } catch (err) {
        status = 'error';
        failure = err instanceof Error ? err.message : String(err);
        send({ type: 'error', message: failure });
      } finally {
        // `run` mutated `messages` in place; persist it so the next turn resumes
        // rather than starting cold. Worth saving even on a failed turn.
        try {
          await store.saveHistory(dehydrate(messages, overrides));
        } catch (err) {
          console.error('[run] history not saved', err);
        }
        await store.finish(status, failure);
        send({ type: 'done', status });
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by the cancel handler.
        }
      }
    },

    // Fired when the browser disconnects. `start` keeps running to completion.
    cancel() {},
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
