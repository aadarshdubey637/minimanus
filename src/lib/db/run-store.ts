import type { SupabaseClient } from '@supabase/supabase-js';
import type { AttachmentRef } from '../attachments';
import type { Database, Json, TaskStatus } from '../supabase/database.types';
import type { Attachment } from '../types';

/** Answer tokens arrive character-by-character; batch them into one write per tick. */
const FLUSH_MS = 1200;

/**
 * Writes one turn of a run to Postgres as it happens.
 *
 * Persistence is best-effort by design: a failed insert is logged but never
 * thrown, because losing a row should not kill a run the user is watching.
 * The stream stays the source of truth for the live view; the database is what
 * the page reloads from afterwards. The two exceptions are `attachments` and
 * `saveHistory`, which the conversation cannot proceed without.
 */
export class RunStore {
  private answer = '';
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> = Promise.resolve();

  constructor(
    private readonly supabase: SupabaseClient<Database>,
    readonly taskId: string,
    readonly turn: number,
  ) {}

  /** Opens the turn's row so the prompt is durable before any model call. */
  async openTurn(prompt: string) {
    const { error } = await this.supabase
      .from('task_turns')
      .insert({ task_id: this.taskId, turn: this.turn, prompt });

    if (error) throw new Error(`Could not start the turn: ${error.message}`);
  }

  /** Opens or settles a step. Re-running with the same id updates in place. */
  async step(id: string, agent: string, label: string, status: 'running' | 'done' | 'error') {
    const seq = Number(id);
    if (!Number.isFinite(seq)) return;

    const { error } = await this.supabase.from('task_steps').upsert(
      { task_id: this.taskId, turn: this.turn, seq, agent, label, status },
      { onConflict: 'task_id,turn,seq' },
    );

    this.warn('step', error?.message);
  }

  /** Sources are task-wide and repeat across turns; the key absorbs duplicates. */
  async source(title: string, url: string) {
    const { error } = await this.supabase
      .from('task_sources')
      .upsert({ task_id: this.taskId, url, title }, { onConflict: 'task_id,url' });

    this.warn('source', error?.message);
  }

  /** Returns the new row's id, which is also the file's download URL segment. */
  async file(name: string, storagePath: string, bytes: number): Promise<string | null> {
    const { data, error } = await this.supabase
      .from('task_files')
      .insert({ task_id: this.taskId, name, storage_path: storagePath, bytes })
      .select('id')
      .single();

    this.warn('file', error?.message);
    return data?.id ?? null;
  }

  /**
   * Records what the user attached to this turn. Unlike the other writes this
   * one throws: the run is about to read these same objects, so a failure here
   * means the turn cannot proceed anyway.
   */
  async attachments(refs: AttachmentRef[]): Promise<Attachment[]> {
    if (!refs.length) return [];

    const { data, error } = await this.supabase
      .from('task_attachments')
      .insert(
        refs.map((r) => ({
          task_id: this.taskId,
          turn: this.turn,
          name: r.name,
          storage_path: r.path,
          mime_type: r.mime,
          bytes: r.bytes,
        })),
      )
      .select('id, name, mime_type');

    if (error) throw new Error(`Could not save the attachments: ${error.message}`);

    return (data ?? []).map((a) => ({
      name: a.name,
      mime: a.mime_type,
      url: `/api/attachments/${a.id}`,
    }));
  }

  /** Buffers an answer token. Flushes on a timer, not per character. */
  token(text: string) {
    this.answer += text;
    this.dirty = true;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, FLUSH_MS);
  }

  private flush() {
    if (!this.dirty) return this.flushing;
    this.dirty = false;

    const snapshot = this.answer;
    // Chain rather than run concurrently, so a slow write can't be overtaken by
    // a newer one and leave a truncated answer as the final value.
    this.flushing = this.flushing.then(async () => {
      const { error } = await this.supabase
        .from('task_turns')
        .update({ answer: snapshot })
        .eq('task_id', this.taskId)
        .eq('turn', this.turn);

      this.warn('answer', error?.message);
    });
    return this.flushing;
  }

  /**
   * The conversation the next turn will resume from. Throws — a lost history
   * silently turns every follow-up into a cold start.
   */
  async saveHistory(history: Json) {
    const { error } = await this.supabase
      .from('tasks')
      .update({ history, updated_at: new Date().toISOString() })
      .eq('id', this.taskId);

    if (error) throw new Error(`Could not save the conversation: ${error.message}`);
  }

  /** Final write: whatever answer we have, plus the thread's terminal status. */
  async finish(status: TaskStatus, errorMessage: string | null) {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = true;
    await this.flush();

    const { error: turnError } = await this.supabase
      .from('task_turns')
      .update({ answer: this.answer })
      .eq('task_id', this.taskId)
      .eq('turn', this.turn);
    this.warn('finish turn', turnError?.message);

    const { error } = await this.supabase
      .from('tasks')
      .update({ status, error: errorMessage, updated_at: new Date().toISOString() })
      .eq('id', this.taskId);

    this.warn('finish', error?.message);
  }

  private warn(what: string, message?: string) {
    if (message) console.error(`[run-store] ${this.taskId}#${this.turn} ${what}: ${message}`);
  }
}
