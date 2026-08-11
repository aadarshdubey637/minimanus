-- Turns a task from a single prompt into a conversation.
-- Run this in the Supabase SQL editor after 0002_attachments.sql.

-- The raw Anthropic message array, so a follow-up resumes the same thread
-- instead of starting cold. Attachment bytes are NOT stored here — they are
-- swapped for `attachment_ref` placeholders and re-read from Storage on resume.
alter table public.tasks add column if not exists history jsonb not null default '[]'::jsonb;

create table if not exists public.task_turns (
  task_id    uuid not null references public.tasks (id) on delete cascade,
  turn       integer not null,
  prompt     text not null,
  answer     text not null default '',
  created_at timestamptz not null default now(),
  primary key (task_id, turn)
);

alter table public.task_turns enable row level security;

drop policy if exists task_turns_owner on public.task_turns;
create policy task_turns_owner on public.task_turns
  for all using (public.owns_task(task_id)) with check (public.owns_task(task_id));

-- Carry every existing task over as its own first turn.
insert into public.task_turns (task_id, turn, prompt, answer, created_at)
select id, 0, prompt, answer, created_at from public.tasks
on conflict (task_id, turn) do nothing;

-- `tasks.prompt` stays as the thread title; the answer now lives per turn.
alter table public.tasks drop column if exists answer;

-- Steps and attachments belong to a turn. Step ids restart at 1 each turn, so
-- the primary key has to widen or the second turn collides with the first.
alter table public.task_steps add column if not exists turn integer not null default 0;
alter table public.task_steps drop constraint if exists task_steps_pkey;
alter table public.task_steps add primary key (task_id, turn, seq);

alter table public.task_attachments add column if not exists turn integer not null default 0;
