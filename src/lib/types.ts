import type { StepStatus, TaskStatus } from './supabase/database.types';

export interface Step {
  /** Stable within its turn — matches `task_steps.seq`. */
  id: string;
  agent: string;
  label: string;
  status: StepStatus;
  /**
   * What the step is doing right now. Live only — it is never persisted, so a
   * rehydrated thread shows the step without it.
   */
  detail?: string;
}

export interface Attachment {
  name: string;
  mime: string;
  /** Absent until the row is persisted — a draft attachment has no id yet. */
  url: string | null;
}

/** One user prompt and everything the agent did in response to it. */
export interface Turn {
  turn: number;
  prompt: string;
  attachments: Attachment[];
  steps: Step[];
  answer: string;
}

export interface Task {
  id: string;
  /** The opening prompt — the thread's title in the sidebar. */
  title: string;
  turns: Turn[];
  /** Sources and deliverables accumulate across the whole thread. */
  sources: { title: string; url: string }[];
  files: { name: string; url: string }[];
  error: string | null;
  running: boolean;
  createdAt: string;
}

/**
 * The wire format of `/api/run`'s SSE stream.
 *
 * Differs from `AgentEvent` in two places: a `turn` frame goes out first so the
 * client learns the row ids it should adopt, and `file` carries a fetchable URL
 * rather than a storage path. Everything after the `turn` frame applies to the
 * task's last turn.
 */
export type ClientEvent =
  | { type: 'turn'; taskId: string; turn: number; createdAt: string; attachments: Attachment[] }
  | { type: 'step'; id: string; agent: string; label: string; status: StepStatus }
  /** Live progress under a running step. Not stored — see `Step.detail`. */
  | { type: 'detail'; id: string; text: string }
  | { type: 'token'; text: string }
  | { type: 'source'; title: string; url: string }
  | { type: 'file'; name: string; url: string }
  | { type: 'error'; message: string }
  | { type: 'done'; status: TaskStatus };
