# ASR All-in-One

A multi-agency CRM and marketing platform (GHL-style): agencies manage client businesses as
sub-accounts, each with its own contacts, pipelines and, in later phases, funnels, calendars,
conversations, automations, courses and community.

- **Architecture and decisions:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **Roadmap and Phase 1 checklist:** [docs/ROADMAP.md](docs/ROADMAP.md)

## Stack

Next.js (App Router) · TypeScript · Supabase (Postgres, Auth) · Drizzle ORM · Tailwind CSS ·
Turborepo + pnpm. Hosted on Vercel.

## Repository layout

```
apps/web        Dashboard for agencies, staff and clients
packages/db     Database schema, migrations, row-level security, typed client
packages/core   Business rules (tenancy, contacts, opportunities), no UI
docs/           Architecture and roadmap
```

## Getting started

Requires Node 22+ and pnpm 10.

```bash
pnpm install
```

1. Create a Supabase project. Copy `.env.example` to `apps/web/.env.local` and fill in the
   values from the project's settings.
2. Apply the database migrations (uses `DATABASE_MIGRATION_URL`):

   ```bash
   pnpm db:migrate
   ```

3. In Supabase → Authentication → URL Configuration, add `http://localhost:3000/auth/confirm`
   (and your production URL) as a redirect URL.
4. Start the app:

   ```bash
   pnpm dev
   ```

## Tests

The database tests run against a real Postgres and check that tenants can never see each
other's data. Locally (no Docker needed):

```bash
bash scripts/test-db.sh start   # prints the TEST_DATABASE_URL to export
export TEST_DATABASE_URL=postgres://postgres@localhost:54329/postgres
pnpm test
```

CI runs the same tests on every push and pull request.

## Changing the database

1. Edit the Drizzle schema in `packages/db/src/schema/`.
2. `pnpm db:generate` to create a migration.
3. New tenant tables also need row-level security policies, an audit trigger and tests: add
   them in a custom migration (`pnpm --filter @asr/db exec drizzle-kit generate --custom`).
