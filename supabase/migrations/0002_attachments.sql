-- Attachments the user sends along with a prompt.
-- Run this in the Supabase SQL editor after 0001_init.sql.
--
-- The bytes live in the same private `task-files` bucket under
-- `{user_id}/uploads/{name}`, so the storage policies from 0001 already cover
-- them — the leading path segment is still the owner check.

create table if not exists public.task_attachments (
  id           uuid primary key default gen_random_uuid(),
  task_id      uuid not null references public.tasks (id) on delete cascade,
  name         text not null,
  storage_path text not null,
  mime_type    text not null,
  bytes        integer not null default 0,
  created_at   timestamptz not null default now()
);

create index if not exists task_attachments_task_idx
  on public.task_attachments (task_id);

alter table public.task_attachments enable row level security;

drop policy if exists task_attachments_owner on public.task_attachments;
create policy task_attachments_owner on public.task_attachments
  for all using (public.owns_task(task_id)) with check (public.owns_task(task_id));
