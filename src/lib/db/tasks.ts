import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../supabase/database.types';
import type { Attachment, Step, Task, Turn } from '../types';

export interface TaskStub {
  id: string;
  title: string;
  createdAt: string;
}

type Client = SupabaseClient<Database>;

/** Sidebar list. RLS scopes this to the caller — no user filter needed here. */
export async function listTaskStubs(supabase: Client, limit = 60): Promise<TaskStub[]> {
  const { data, error } = await supabase
    .from('tasks')
    .select('id, prompt, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw new Error(error.message);

  return (data ?? []).map((t) => ({ id: t.id, title: t.prompt, createdAt: t.created_at }));
}

/**
 * Rehydrates one thread in full. Returns null when the id does not exist or
 * belongs to someone else — RLS makes those two cases indistinguishable, which
 * is what we want.
 */
export async function loadTask(supabase: Client, id: string): Promise<Task | null> {
  const { data: row, error } = await supabase
    .from('tasks')
    .select('id, prompt, error, status, created_at')
    .eq('id', id)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!row) return null;

  const [turns, steps, sources, files, attachments] = await Promise.all([
    supabase
      .from('task_turns')
      .select('turn, prompt, answer')
      .eq('task_id', id)
      .order('turn', { ascending: true }),
    supabase
      .from('task_steps')
      .select('turn, seq, agent, label, status')
      .eq('task_id', id)
      .order('turn', { ascending: true })
      .order('seq', { ascending: true }),
    supabase
      .from('task_sources')
      .select('title, url')
      .eq('task_id', id)
      .order('created_at', { ascending: true }),
    supabase
      .from('task_files')
      .select('id, name')
      .eq('task_id', id)
      .order('created_at', { ascending: true }),
    supabase
      .from('task_attachments')
      .select('id, turn, name, mime_type')
      .eq('task_id', id)
      .order('created_at', { ascending: true }),
  ]);

  // Bucket the per-turn rows once rather than filtering inside the map.
  const stepsByTurn = new Map<number, Step[]>();
  for (const s of steps.data ?? []) {
    const list = stepsByTurn.get(s.turn) ?? [];
    list.push({ id: String(s.seq), agent: s.agent, label: s.label, status: s.status });
    stepsByTurn.set(s.turn, list);
  }

  const attachmentsByTurn = new Map<number, Attachment[]>();
  for (const a of attachments.data ?? []) {
    const list = attachmentsByTurn.get(a.turn) ?? [];
    list.push({ name: a.name, mime: a.mime_type, url: `/api/attachments/${a.id}` });
    attachmentsByTurn.set(a.turn, list);
  }

  const rebuilt: Turn[] = (turns.data ?? []).map((t) => ({
    turn: t.turn,
    prompt: t.prompt,
    answer: t.answer,
    steps: stepsByTurn.get(t.turn) ?? [],
    attachments: attachmentsByTurn.get(t.turn) ?? [],
  }));

  return {
    id: row.id,
    title: row.prompt,
    turns: rebuilt,
    error: row.error,
    // A row still marked 'running' means the server was interrupted; showing it
    // as live would leave a caret blinking forever.
    running: false,
    createdAt: row.created_at,
    sources: (sources.data ?? []).map((s) => ({ title: s.title, url: s.url })),
    files: (files.data ?? []).map((f) => ({ name: f.name, url: `/api/files/${f.id}` })),
  };
}

/**
 * Marks runs that were interrupted mid-flight as failed.
 *
 * A row stays `'running'` when the server process dies before `finish()` — a
 * deploy, a crash, a serverless timeout. Nothing else ever writes that row
 * again, so without this it lies forever. RLS scopes the update to the caller.
 */
export async function failStaleRuns(supabase: Client, olderThanMinutes = 20) {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000).toISOString();

  const { error } = await supabase
    .from('tasks')
    .update({
      status: 'error',
      error: 'This run was interrupted before it finished.',
      updated_at: new Date().toISOString(),
    })
    .eq('status', 'running')
    .lt('updated_at', cutoff);

  if (error) console.error('Could not clear stale runs', error.message);
}
