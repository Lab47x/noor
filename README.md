# Noor

A story creation platform for creators. A workspace holds shared characters, styles, voices, agents and rule presets. Each project (one film or episode) has its own coordinator, memory and threads, where agents write scripts, draw keyframes, voice narration, design sound and assemble the edit. Output is images with sound, or animation.

This is the first build: the data model, the API, the job layer with stub providers, and the web app.

## What works now

- **Workspaces and projects.** Projects pick a rule preset and can override it. Each project has a coordinator chat, threads, a script, a storyboard, memory files and rules.
- **Threads.** Status, checklist, event feed, outputs, decision cards, dependencies, review (approve or ask for changes), pause and resume. Follow-ups in the project chat go to the open thread already on that work.
- **Decisions.** Only a signed-in person can answer. A script-lock approval locks the script, and every answer is written to the project's `decisions.md`.
- **Rules as settings.** Depiction (per character), music (none, imported only, generated), source review with named approvers, approval gates, narration only and lip sync. Presets live in the workspace and projects override them.
- **One fixed rule.** AI never generates Quran recitation. Recitation lines take only a recording a person makes in the browser or uploads with a credit. The coordinator refuses such requests, the job layer refuses speech and music jobs on recitation lines, the database rejects generated recitation assets, and a render is blocked while any recitation line has no recording.
- **Job layer.** Every provider call goes through a policy check, then budget checks for the thread and the project, then the provider. Outputs are stored in R2 as assets with provenance (provider, model, prompt, cost, thread).
- **Stub providers.** Until keys are added, image, video, speech, sound, music, language model and render providers return placeholders, so the full loop runs end to end. Press **Run** in a thread to do one pass.

Not built yet: real agents (Claude via the Agents SDK), real media providers, Neon Auth sign-in, the timeline player, renders to MP4.

## Stack

- React 19 and Vite, served by a Cloudflare Worker (static assets, with `/api/*` going to the Worker)
- Hono for the API, Postgres.js over Hyperdrive to Neon Postgres
- R2 for media
- Design system: `src/client/styles/tokens.css`, `noor.css`, `app.css` and `src/client/lib/noor-ds.js` (icons are Lucide, ISC, see `LICENSE-lucide.txt`)

## Run it locally

You need Node 22+ and a local Postgres.

```sh
npm install
cp .dev.vars.example .dev.vars          # AUTH_MODE=dev signs you in as the seed user
createuser -s noor && createdb -O noor noor && createdb -O noor noor_test   # once
psql -c "ALTER USER noor PASSWORD 'noor'"                                    # once
npm run db:reset                         # schema and seed data (local only)
npm run dev                              # http://127.0.0.1:5173
```

The local Worker reaches Postgres through Hyperdrive's `localConnectionString` in `wrangler.jsonc` (`postgres://noor:noor@localhost:5432/noor`).

In dev mode you can act as another seed user by setting `localStorage['noor-dev-user']` to another seed email: `maryam@example.com` is an editor in Al Noor Studio and a viewer in Tidewater Tales; `yusuf@example.com` and `hana@example.com` are editors.

## Tests

```sh
npm run typecheck
npm test                 # rules, database guards and API (uses the local noor_test database)
npm run db:reset && npm run dev   # then, in another shell:
npm run test:e2e         # browser smoke test with Playwright; screenshots in test-output/
```

## Database

Migrations are plain SQL in `db/migrations`. The seed in `db/seed/dev_seed.sql` is for local development only.

The Neon project is **Noor** (`autumn-lake-24760912`, AWS Frankfurt, Postgres 18). The `main` branch has the schema and no data. A `dev` branch exists for trying things. To apply a new migration to Neon:

```sh
DATABASE_URL='postgres://…neon.tech/noor?sslmode=require' npm run db:migrate
```

## Deploy

1. Create the R2 bucket `noor-media`.
2. Create a Hyperdrive config for the Neon connection string and put its id in `wrangler.jsonc` (it is a placeholder now).
3. `npm run deploy`.

**Sign-in is not wired yet.** A deployed Worker returns 501 for every API call, because `AUTH_MODE` defaults to `neon` and Neon Auth is the next step. Never set `AUTH_MODE=dev` on a deployed Worker: dev mode trusts a request header for identity.

## Keys

Add these as Worker secrets (`wrangler secret put …`) or to `.dev.vars` locally. Without them the stubs are used.

- `ANTHROPIC_API_KEY`: coordinator and agents (not connected yet; the coordinator runs in an offline keyword mode)
- Image, video and voice provider keys: each provider sits behind `src/worker/providers/types.ts`; add a real one in `registry.ts`.

## Layout

```
db/migrations/        schema, triggers and guards
db/seed/              local seed data (three example projects across two workspaces)
src/shared/           domain constants, rules and the job policy (used by the Worker and the app)
src/worker/           Hono API, job layer, offline coordinator, stub thread runner, providers
src/client/           React app: shell, views, design system
test/                 vitest API and database tests, e2e smoke test
```
