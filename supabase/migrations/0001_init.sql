-- miniManus schema.
-- Paste this whole file into the Supabase SQL editor and run it once.
--
-- Every table is owned by a user and locked behind RLS, so the browser can read
-- with the anon key and still only ever see its own rows.

-- ---------------------------------------------------------------- tables

create table if not exists public.tasks (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  prompt     text not null,
  answer     text not null default '',
  error      text,
  status     text not null default 'running' check (status in ('running', 'done', 'error')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tasks_user_created_idx
  on public.tasks (user_id, created_at desc);

-- `seq` is the orchestrator's step id: stable for the life of a run, so the
-- running -> done transition is an upsert on (task_id, seq) rather than a guess.
create table if not exists public.task_steps (
  task_id    uuid not null references public.tasks (id) on delete cascade,
  seq        integer not null,
  agent      text not null,
  label      text not null,
  status     text not null check (status in ('running', 'done', 'error')),
  created_at timestamptz not null default now(),
  primary key (task_id, seq)
);

create table if not exists public.task_sources (
  task_id    uuid not null references public.tasks (id) on delete cascade,
  url        text not null,
  title      text not null default '',
  created_at timestamptz not null default now(),
  primary key (task_id, url)
);

create table if not exists public.task_files (
  id           uuid primary key default gen_random_uuid(),
  task_id      uuid not null references public.tasks (id) on delete cascade,
  name         text not null,
  storage_path text not null,
  bytes        integer not null default 0,
  created_at   timestamptz not null default now()
);

create index if not exists task_files_task_idx on public.task_files (task_id);

-- ---------------------------------------------------------------- row level security

alter table public.tasks        enable row level security;
alter table public.task_steps   enable row level security;
alter table public.task_sources enable row level security;
alter table public.task_files   enable row level security;

drop policy if exists tasks_owner on public.tasks;
create policy tasks_owner on public.tasks
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Children inherit ownership from their task. `owns_task` is stable + security
-- definer so the check itself is not re-filtered by tasks' own policy.
create or replace function public.owns_task(t uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.tasks
    where tasks.id = t and tasks.user_id = auth.uid()
  );
$$;

drop policy if exists task_steps_owner on public.task_steps;
create policy task_steps_owner on public.task_steps
  for all using (public.owns_task(task_id)) with check (public.owns_task(task_id));

drop policy if exists task_sources_owner on public.task_sources;
create policy task_sources_owner on public.task_sources
  for all using (public.owns_task(task_id)) with check (public.owns_task(task_id));

drop policy if exists task_files_owner on public.task_files;
create policy task_files_owner on public.task_files
  for all using (public.owns_task(task_id)) with check (public.owns_task(task_id));

-- ---------------------------------------------------------------- storage

-- Private bucket: objects are only reachable through a signed URL we mint
-- server-side after checking the row belongs to the caller.
insert into storage.buckets (id, name, public)
values ('task-files', 'task-files', false)
on conflict (id) do nothing;

-- Object keys are `{user_id}/{task_id}/{filename}`, so the first path segment
-- is the owner check.
drop policy if exists task_files_read on storage.objects;
create policy task_files_read on storage.objects
  for select
  using (
    bucket_id = 'task-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists task_files_write on storage.objects;
create policy task_files_write on storage.objects
  for insert
  with check (
    bucket_id = 'task-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists task_files_delete on storage.objects;
create policy task_files_delete on storage.objects
  for delete
  using (
    bucket_id = 'task-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
