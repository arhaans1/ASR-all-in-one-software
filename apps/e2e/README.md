# End-to-end tests (money flows)

Playwright tests of the flows that must never break, run against a **production build** of `apps/web`:

| Spec | Flow |
|---|---|
| `01-signup` | Sign up → agency → client account → sign out and back in |
| `02-funnel-form` | Lead magnet funnel published → visitor fills the popup form → contact with the funnel's tag, form submission, deal → "Form submitted" automation runs (tag, delivery email) |
| `03-calendar-booking` | Calendar → public booking page → appointment in the Calendar view and the Appointment list → reschedule and cancel from the details panel |
| `04-razorpay-checkout` | GST profile → Razorpay test keys (checked) → product with GST → checkout → Razorpay hosted page → thank-you page → order paid, buyer tagged → GST invoice |
| `05-conversations-email` | Contact → Conversations → email sent with Amazon SES → the contact's reply (SES → SNS, signed) lands in the same thread |
| `06-mobile-layout` | The most-used pages at phone width (390px), with the data 02–05 created: none may be wider than the screen; the Calendar view opens on one day |

Nothing paid or outside is called. `servers/start.ts` (Playwright's `webServer`) starts:

- a fresh database `asr_e2e` (on the `TEST_DATABASE_URL` server) with every migration;
- `servers/fake-auth.ts`, a small stand-in for Supabase Auth (sign-up, password sign-in, refresh, `/user`);
- `servers/mocks.ts`, stand-ins for Razorpay (key check, payment links, a hosted payment page that returns a
  correctly signed callback), Amazon SES v2 / STS / SNS (sends recorded; `/__mock/sns-sign` signs SNS messages
  with its own certificate, as SNS would) and Resend;
- `next start` with `servers/fetch-preload.mjs`, which sends the app's calls to those hosts to the mocks and
  refuses any other outside host.

Tests read what the app stored with a superuser connection (`tests/helpers.ts` → `db`) and what it sent with
`sentTo("ses" | "razorpay" | "resend")`; they never arrange app state in the database.

## Running

```bash
bash scripts/test-db.sh start && export TEST_DATABASE_URL=postgres://postgres@localhost:54329/postgres
```

```bash
pnpm --filter @asr/e2e e2e:build
```

Build right before the browser tests: `pnpm typecheck` and the web tests write the public pages' scripts
(`apps/web/public/_asr`) again, and a build made before them then asks for files that are gone.

```bash
pnpm --filter @asr/e2e e2e
```

Rebuild after changing app code (the Supabase URL is inlined at build time). Locally, a server already running
on port 3100 is reused; CI (`.github/workflows/ci.yml`, in six shards: docs/CI.md) always starts a new one and uploads the
Playwright report when something fails. Chromium comes from `playwright install chromium` (CI) or
`PLAYWRIGHT_BROWSERS_PATH`; `PW_CHROMIUM_PATH` points at another Chromium binary if needed.
