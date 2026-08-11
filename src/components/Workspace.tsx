'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import Composer from '@/components/Composer';
import TaskView from '@/components/TaskView';
import { loadTask, type TaskStub } from '@/lib/db/tasks';
import { uploadAttachments } from '@/lib/db/upload';
import { supabaseBrowser } from '@/lib/supabase/client';
import type { Attachment, ClientEvent, Step, Task, Turn } from '@/lib/types';

const SUGGESTIONS = [
  {
    glyph: '◔',
    text: 'Research the EU AI Act timeline and hand me a PDF brief of what changes this year.',
  },
  {
    glyph: '◈',
    text: 'Benchmark the top 3 open-source vector databases and export a comparison report as PDF.',
  },
  {
    glyph: '◑',
    text: 'Summarize this week’s biggest AI model releases with sources — chat answer is fine.',
  },
];

const CHIPS = ['Research brief', 'Competitor scan', 'Market sizing', 'Export PDF', 'More'];

/** Placeholder id used until `/api/run` reports the row it created. */
function draftId() {
  return `draft-${Math.random().toString(36).slice(2, 9)}`;
}

const isDraft = (id: string) => id.startsWith('draft-');

function newTurn(prompt: string, attachments: Attachment[]): Turn {
  return { turn: -1, prompt, attachments, steps: [], answer: '' };
}

function newTask(id: string, turn: Turn): Task {
  return {
    id,
    title: turn.prompt,
    turns: [turn],
    sources: [],
    files: [],
    error: null,
    running: true,
    createdAt: new Date().toISOString(),
  };
}

/** Replaces the thread's last turn — every streamed event belongs to it. */
function patchLastTurn(t: Task, fn: (turn: Turn) => Turn): Task {
  if (!t.turns.length) return t;
  const turns = [...t.turns];
  turns[turns.length - 1] = fn(turns[turns.length - 1]);
  return { ...t, turns };
}

/** Applies one SSE frame to a task. Pure — all the streaming logic lives here. */
function reduce(t: Task, ev: ClientEvent): Task {
  switch (ev.type) {
    case 'step':
      return patchLastTurn(t, (turn) => {
        const next: Step = { id: ev.id, agent: ev.agent, label: ev.label, status: ev.status };
        const i = turn.steps.findIndex((s) => s.id === ev.id);
        if (i === -1) return { ...turn, steps: [...turn.steps, next] };
        const steps = [...turn.steps];
        // `next` carries no detail, so the progress line clears when the step
        // moves to done — which is what we want.
        steps[i] = next;
        return { ...turn, steps };
      });
    case 'detail':
      return patchLastTurn(t, (turn) => {
        const i = turn.steps.findIndex((s) => s.id === ev.id);
        if (i === -1) return turn;
        const steps = [...turn.steps];
        steps[i] = { ...steps[i], detail: ev.text };
        return { ...turn, steps };
      });
    case 'token':
      return patchLastTurn(t, (turn) => ({ ...turn, answer: turn.answer + ev.text }));
    case 'source':
      return t.sources.some((s) => s.url === ev.url)
        ? t
        : { ...t, sources: [...t.sources, { title: ev.title, url: ev.url }] };
    case 'file':
      return { ...t, files: [...t.files, { name: ev.name, url: ev.url }] };
    case 'error':
      return { ...t, error: ev.message };
    case 'done':
      return { ...t, running: false };
    default:
      return t;
  }
}

export default function Workspace({
  email,
  userId,
  initialStubs,
}: {
  email: string;
  userId: string;
  initialStubs: TaskStub[];
}) {
  const router = useRouter();

  const [stubs, setStubs] = useState<TaskStub[]>(initialStubs);
  const [cache, setCache] = useState<Record<string, Task>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hydrating, setHydrating] = useState(false);
  const [busy, setBusy] = useState(false);

  // The live thread's id. For a brand-new task it starts as a draft id and is
  // rewritten in place once the server reports the real one, so events that
  // arrive either side of the swap land on the same task.
  const liveId = useRef<string | null>(null);

  // Lets the stop button cut the stream. The server finishes the run either
  // way, so the result still lands in the database.
  const abort = useRef<AbortController | null>(null);

  const active = activeId ? (cache[activeId] ?? null) : null;

  const patchTask = useCallback((id: string | null, fn: (t: Task) => Task) => {
    setCache((prev) => {
      const current = id ? prev[id] : null;
      return id && current ? { ...prev, [id]: fn(current) } : prev;
    });
  }, []);

  // Resolves the live id now, not when React runs the updater — by then the
  // run may have ended and cleared the ref.
  const patchLive = useCallback(
    (fn: (t: Task) => Task) => patchTask(liveId.current, fn),
    [patchTask],
  );

  /**
   * Binds the just-sent turn to the rows the database created: renames a draft
   * task, numbers the turn, and swaps optimistic attachments for persisted ones
   * (which have download URLs).
   */
  const adopt = useCallback(
    (realId: string, turn: number, createdAt: string, attachments: Attachment[]) => {
      const current = liveId.current;
      if (!current) return;
      liveId.current = realId;

      setCache((prev) => {
        const task = prev[current];
        if (!task) return prev;
        const settled = patchLastTurn(task, (t) => ({ ...t, turn, attachments }));
        if (current === realId) return { ...prev, [realId]: settled };
        const { [current]: _drop, ...rest } = prev;
        return { ...rest, [realId]: { ...settled, id: realId, createdAt } };
      });

      if (current !== realId) {
        setStubs((prev) => prev.map((s) => (s.id === current ? { ...s, id: realId, createdAt } : s)));
        setActiveId((prev) => (prev === current ? realId : prev));
      }
    },
    [],
  );

  const select = useCallback(
    async (id: string) => {
      setActiveId(id);
      if (cache[id]) return;

      setHydrating(true);
      try {
        const task = await loadTask(supabaseBrowser(), id);
        if (task) setCache((prev) => ({ ...prev, [id]: task }));
      } catch (err) {
        console.error('Could not load task', err);
      } finally {
        setHydrating(false);
      }
    },
    [cache],
  );

  const stop = useCallback(() => abort.current?.abort(), []);

  const signOut = useCallback(async () => {
    await supabaseBrowser().auth.signOut();
    router.replace('/login');
    router.refresh();
  }, [router]);

  const start = useCallback(
    async (prompt: string, files: File[] = []) => {
      // An open, settled thread gets a follow-up; otherwise this starts a new one.
      const existing = activeId && !busy ? (cache[activeId] ?? null) : null;
      const continuing = existing && !existing.running ? existing : null;

      const drafts: Attachment[] = files.map((f) => ({ name: f.name, mime: f.type, url: null }));
      const turn = newTurn(prompt, drafts);

      const id = continuing ? continuing.id : draftId();
      liveId.current = id;

      if (continuing) {
        setCache((prev) => ({
          ...prev,
          [id]: { ...continuing, turns: [...continuing.turns, turn], running: true, error: null },
        }));
      } else {
        setCache((prev) => ({ ...prev, [id]: newTask(id, turn) }));
        setStubs((prev) => [{ id, title: prompt, createdAt: new Date().toISOString() }, ...prev]);
        setActiveId(id);
      }
      setBusy(true);

      const controller = new AbortController();
      abort.current = controller;

      try {
        // Bytes go browser -> Storage directly; the API only sees the paths.
        const attachments = files.length
          ? await uploadAttachments(supabaseBrowser(), userId, files)
          : [];

        const res = await fetch('/api/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            attachments,
            taskId: continuing ? continuing.id : undefined,
            // Only the browser knows what "today" means for this user.
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const msg = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          patchLive((t) => ({ ...t, error: msg.error ?? 'Request failed', running: false }));
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });

          const frames = buf.split('\n\n');
          buf = frames.pop() ?? '';

          for (const frame of frames) {
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            const ev = JSON.parse(line.slice(6)) as ClientEvent;

            if (ev.type === 'turn') {
              adopt(ev.taskId, ev.turn, ev.createdAt, ev.attachments);
              continue;
            }
            patchLive((t) => reduce(t, ev));
          }
        }
      } catch (err) {
        // Stopping is a choice, not a failure — the partial answer stays put.
        if (!controller.signal.aborted) {
          patchLive((t) => ({
            ...t,
            error: err instanceof Error ? err.message : String(err),
          }));
        }
      } finally {
        patchLive((t) => ({ ...t, running: false }));
        liveId.current = null;
        abort.current = null;
        setBusy(false);
      }
    },
    [activeId, busy, cache, adopt, patchLive, userId],
  );

  return (
    <div className="shell">
      <Sidebar
        tasks={stubs}
        activeId={activeId}
        loading={hydrating}
        email={email}
        onNew={() => setActiveId(null)}
        onSelect={select}
        onSignOut={signOut}
      />

      <main className="main">
        <header className="topbar">
          <div className="model-pill">
            miniManus 0.1
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </div>
          <div className="credits">
            <span style={{ color: 'var(--accent)' }}>✦</span> 3 agents
          </div>

          {/* Under 860px the sidebar is hidden, taking task history, "New task"
              and "Sign out" with it. CSS reveals these stand-ins at that
              breakpoint. A native select is used for history because phones
              render it as their own scrollable picker. */}
          <div className="mobile-actions">
            {stubs.length > 0 && (
              <select
                className="mobile-tasks"
                aria-label="Task history"
                value={activeId ?? ''}
                onChange={(e) => {
                  if (e.target.value) select(e.target.value);
                }}
              >
                <option value="">Tasks</option>
                {stubs.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            )}
            <button onClick={() => setActiveId(null)}>New task</button>
            <button onClick={signOut}>Sign out</button>
          </div>
        </header>

        <div className="stage">
          <div className="stage-inner">
            {active ? (
              <>
                <TaskView task={active} />

                {/* Follow-ups continue the same thread; the agent keeps its context. */}
                <div className="followup">
                  <Composer
                    onSubmit={start}
                    onStop={stop}
                    busy={busy || active.running}
                    placeholder="Ask a follow-up — miniManus remembers this conversation."
                  />
                  {!active.running && !isDraft(active.id) && (
                    <div className="newtask">
                      <button onClick={() => setActiveId(null)}>Start a new task</button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="hero">
                  <div className="plan-row">
                    <span>Local build</span>
                    <span className="sep">|</span>
                    <a href="https://manus.im" target="_blank" rel="noreferrer">
                      Inspired by Manus
                    </a>
                  </div>
                  <h1>What can I do for you?</h1>
                </div>

                <Composer onSubmit={start} onStop={stop} busy={busy} autoFocus />

                <div className="suggest-head">
                  <span>Suggested for you</span>
                </div>
                <div className="cards">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.text} className="card" onClick={() => start(s.text)}>
                      <span className="glyph">{s.glyph}</span>
                      <span>{s.text}</span>
                    </button>
                  ))}
                </div>

                <div className="chips">
                  {CHIPS.map((c) => (
                    <button key={c} type="button">
                      {c}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
