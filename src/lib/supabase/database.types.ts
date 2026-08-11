/**
 * Hand-maintained mirror of `supabase/migrations/0001_init.sql`.
 *
 * Kept by hand rather than generated so the project stays a plain `npm install`
 * with no CLI step. If you change the SQL, change this too.
 */

export type StepStatus = 'running' | 'done' | 'error';
export type TaskStatus = 'running' | 'done' | 'error';

/** Anything Postgres will accept in a `jsonb` column. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface Database {
  public: {
    Tables: {
      tasks: {
        Row: {
          id: string;
          user_id: string;
          /** First prompt of the thread — used as the sidebar title. */
          prompt: string;
          /** Anthropic messages with attachment bytes swapped for refs. */
          history: Json;
          error: string | null;
          status: TaskStatus;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          prompt: string;
          history?: Json;
          error?: string | null;
          status?: TaskStatus;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          history?: Json;
          error?: string | null;
          status?: TaskStatus;
          updated_at?: string;
        };
        Relationships: [];
      };
      task_turns: {
        Row: {
          task_id: string;
          turn: number;
          prompt: string;
          answer: string;
          created_at: string;
        };
        Insert: {
          task_id: string;
          turn: number;
          prompt: string;
          answer?: string;
          created_at?: string;
        };
        Update: { answer?: string };
        Relationships: [];
      };
      task_steps: {
        Row: {
          task_id: string;
          turn: number;
          seq: number;
          agent: string;
          label: string;
          status: StepStatus;
          created_at: string;
        };
        Insert: {
          task_id: string;
          turn: number;
          seq: number;
          agent: string;
          label: string;
          status: StepStatus;
          created_at?: string;
        };
        Update: { label?: string; status?: StepStatus };
        Relationships: [];
      };
      task_sources: {
        Row: { task_id: string; url: string; title: string; created_at: string };
        Insert: { task_id: string; url: string; title?: string; created_at?: string };
        Update: { title?: string };
        Relationships: [];
      };
      task_files: {
        Row: {
          id: string;
          task_id: string;
          name: string;
          storage_path: string;
          bytes: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          name: string;
          storage_path: string;
          bytes?: number;
          created_at?: string;
        };
        Update: { name?: string };
        Relationships: [];
      };
      task_attachments: {
        Row: {
          id: string;
          task_id: string;
          turn: number;
          name: string;
          storage_path: string;
          mime_type: string;
          bytes: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          turn: number;
          name: string;
          storage_path: string;
          mime_type: string;
          bytes?: number;
          created_at?: string;
        };
        Update: { name?: string };
        Relationships: [];
      };
    };
    Views: Record<never, never>;
    Functions: {
      owns_task: { Args: { t: string }; Returns: boolean };
    };
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
}

/** Bucket that holds generated PDFs. Private — served via signed URLs. */
export const FILES_BUCKET = 'task-files';
