# miniManus

A small Manus-style agent workspace in Next.js. Three agents, one live event stream,
and a Supabase Postgres backing store so tasks survive a reload.

**Live demo → [minimanus-tawny.vercel.app](https://minimanus-tawny.vercel.app)**

| Agent | Where | What it does |
|---|---|---|
| **Orchestrator** | `src/lib/agents/orchestrator.ts` | Plans, delegates, writes the final Markdown. Runs a manual tool loop and executes parallel tool calls concurrently. |
| **Researcher** | `src/lib/agents/researcher.ts` | Claude + the server-side `web_search_20260209` tool. Returns a sourced Markdown brief. |
| **PDF generator** | `src/lib/agents/pdf.ts` | Deterministic Markdown → A4 PDF via `pdf-lib`, uploaded to Supabase Storage. No model call — faster, cheaper, reproducible. |

## Setup

You need a free Supabase project and an Anthropic API key.

**1. Create the Supabase project** at [supabase.com/dashboard](https://supabase.com/dashboard).

**2. Run the schema.** Open *SQL Editor* and run the migrations in order —
`supabase/migrations/0001_init.sql`, then `0002_attachments.sql`. Together they
create the five tables, their row level security policies, and the private
`task-files` storage bucket.

**3. Configure auth.** Under *Authentication → Providers*, make sure **Email** is
enabled. For local development, turn **Confirm email** *off* under
*Authentication → Sign In / Providers → Email* so you can sign up and land straight
in the app. Leave it on in production — the app handles the confirmation flow via
`/auth/callback`.

Under *Authentication → URL Configuration*, add `http://localhost:3000/**` to
**Redirect URLs**.

**4. Fill in the environment.** Copy the keys from *Project Settings → API*:

```bash
cp .env.example .env.local
```

```
ANTHROPIC_API_KEY=sk-ant-...
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhb...
```

There is deliberately **no service-role key**. Every read and write — including
storage uploads — runs as the signed-in user, so RLS is the only access rule and
there is no privileged path to get wrong.

**5. Run it.**

```bash
npm install
npm run dev          # http://localhost:3000
```

First visit redirects to `/login`. Sign up, and you are in.

## Data model

`supabase/migrations/0001_init.sql`, mirrored for TypeScript in
`src/lib/supabase/database.types.ts` — change one, change the other.

```
tasks             id, user_id, prompt, answer, error, status, created_at
task_steps        (task_id, seq) → agent, label, status
task_sources      (task_id, url) → title
task_files        id, task_id, name, storage_path, bytes        ← generated PDFs
task_attachments  id, task_id, name, storage_path, mime_type    ← user uploads
```

Every table is `for all using (auth.uid() = user_id)`, directly on `tasks` and via
the `owns_task()` helper on the children. The browser queries Postgres with the
anon key and still only ever sees its own rows.

Both live in the private `task-files` bucket — generated PDFs under
`{user_id}/{task_id}/{name}`, uploads under `{user_id}/uploads/{name}`. That
first path segment is what the storage policy checks.

## Attachments

The `+` in the composer takes PDFs, images (jpeg/png/gif/webp), and text files:
at most 5 per prompt, 10 MB each, 18 MB total (the Messages API caps a request
at 32 MB and base64 inflates by ~1.37×). Limits live in `src/lib/attachments.ts`
and are enforced on both sides — the browser check is a courtesy, `/api/run`'s
is the rule.

Bytes go **browser → Storage directly**, so multi-megabyte bodies never touch the
app server; the client sends only storage paths, which the route verifies start
with the caller's own `{user_id}/uploads/` prefix. `src/lib/agents/input.ts` then
reads them back and inlines them as `document` / `image` content blocks, with a
`cache_control` breakpoint after the last one — the orchestrator loop re-sends
the opening turn on every iteration, so from the second turn on the attachments
are read from cache instead of re-uploaded.

## Deploying

The live demo runs on **Vercel**, deployed from this repo. The three environment
variables below must exist in the project *before* the first build — Next.js
inlines the two `NEXT_PUBLIC_*` ones into the client bundle at build time, so
adding them afterwards requires a redeploy to take effect.

```bash
vercel link
vercel env add ANTHROPIC_API_KEY production        # repeat for the two NEXT_PUBLIC_* vars
vercel --prod
```

On serverless, `/api/run` is bounded by `maxDuration = 300` (see
`src/app/api/run/route.ts`) and needs Fluid Compute enabled — without it the
platform caps functions at 60s and a long research run is cut off mid-stream.

### Container

`Dockerfile` targets a persistent container host (Railway, Render, Fly.io, a
VPS). That's the right shape for long runs: they routinely take 3–6 minutes, and
a container has no request timeout at all.

```bash
docker build \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
  -t minimanus .
docker run -p 3000:3000 -e ANTHROPIC_API_KEY=sk-ant-... minimanus
```

The two `NEXT_PUBLIC_*` values are **build args, not runtime env** — Next.js
inlines them into the client bundle at build time, so setting them only at
`docker run` leaves the browser with `undefined`. `ANTHROPIC_API_KEY` is
server-side and belongs at runtime. Add your deployed origin to Supabase's
*Authentication → URL Configuration → Redirect URLs*.

A run killed mid-flight (deploy, crash) leaves its row marked `running` — nothing
writes that row again. `failStaleRuns()` settles anything stuck for over 20
minutes on the next page load.

## How a task flows

```
POST /api/run  ──►  insert tasks row  ──►  orchestrator loop  ──►  SSE events  ──►  UI
                          │                  ├─ research(question)     → step / source
                          │                  └─ generate_pdf(markdown) → step / file
                          └─────────────── every event also written to Postgres
```

The route is the only thing that talks to the browser, and it persists as it
streams. Two consequences worth knowing:

- **Steps carry a stable `id`** (`task_steps.seq`), assigned in the orchestrator.
  Parallel tool calls mean several steps are open at once, so the running → done
  transition is matched by id rather than by position.
- **Closing the tab does not cancel the run.** The stream's `cancel` handler stops
  enqueueing but the loop keeps going, so the finished answer is in the database
  when you come back.

Answer tokens are buffered and flushed about once a second rather than written per
character. Persistence is best-effort throughout: a failed insert is logged, never
thrown, because losing a row should not kill a run you are watching.

Downloads go through `GET /api/files/[id]`, where the id is a `task_files` row.
RLS on that table *is* the ownership check; the route then mints a 60-second signed
URL and redirects. Nothing touches the filesystem, so there is no path to traverse.

## Model configuration

`src/lib/anthropic.ts` pins `claude-opus-5`. Speed comes from effort, not a smaller model:

- Orchestrator: `effort: "low"` — planning and delegation are cheap decisions.
- Researcher: `effort: "medium"` — searching and synthesis benefit from a bit more.

Raise either in place if you want deeper work. Thinking is left on (Opus 5's default);
disabling it on this model can make tool calls arrive as plain text that never executes.

## Layout

```
src/
  middleware.ts              session refresh + auth guard
  app/
    page.tsx                 server component: loads the user's task list
    login/page.tsx           email + password sign in / sign up
    auth/callback/route.ts   exchanges email-link codes for a session
    api/run/route.ts         SSE endpoint, writes as it streams
    api/files/[id]/route.ts  signed-URL redirect for a stored PDF
    globals.css              all styling (no CSS framework)
  components/                Workspace, Sidebar, Composer, TaskView
  lib/
    anthropic.ts             client, model, agent event types
    types.ts                 UI task shape + SSE wire format
    agents/                  orchestrator, researcher, pdf
    db/                      run-store (writes), tasks (reads)
    supabase/                browser + server clients, schema types
supabase/migrations/         the SQL to paste into Supabase
```

`.outputs/` is left over from the filesystem era and is no longer written to —
safe to delete along with its two `.gitignore` lines.

## Extending it

Add an agent by appending a tool to `TOOLS` in `orchestrator.ts` and handling its name in
the `Promise.all` dispatch. Give it a step id from `nextStepId()` so it persists, and
handle whatever it yields in the `switch` in `api/run/route.ts`.
