# AI generators (CAM)

Project Studio generators create CAM sales pages, product mockups, LMS banners and Meta image ads
inside a client account. The agency team runs them; only the agency owner edits skills. Every call
is logged with its real cost, and each client account can have a monthly cap.

Built in four PRs: **A** providers, keys, prices, usage, caps (this file covers A); **B** skills, the
job queue, copy and page generators; **C** image generators and the media library; **D** budgets
dashboard. Later sections are filled in as they land.

## Who can do what

| Action | Needs |
|---|---|
| Save or remove provider keys, change routing, prices, caps | `ai_settings.manage` (agency owner and admin) |
| Run a generator in a client account | `project_studio.generate` there. It's super-admin-only: the platform owner switches it on for the agency (Agency → Roles), then agency owner and admin roles carry it; clients get it only one person at a time |
| See spend | Agency members (every account); people with Project Studio in that account (their account) |

## Providers and keys (`agency_ai_keys`)

Keys are stored **per agency**; client accounts use their agency's keys, so providers bill the agency
directly.

- Anthropic, OpenAI, xAI, and optionally OpenRouter (bring your own key).
- Encrypted by the app (AES-256-GCM, `APP_ENCRYPTION_KEY`) before they reach the database.
- The encrypted column isn't readable through the API roles. The server gets it through
  `app.get_agency_ai_key(sub, provider)`, which needs `project_studio.generate` in that account.
- **Env fallback:** for the agency in `AI_ENV_FALLBACK_AGENCY_ID` (ASR's own), the server's
  `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `XAI_API_KEY` / `OPENROUTER_API_KEY` are used when the agency
  hasn't saved a key.

## Routing (`agency_ai_routing`)

Defaults, editable per job type in Agency → AI settings:

| Job | Default |
|---|---|
| Copy | Anthropic `claude-sonnet-5-5` |
| Page build | Anthropic `claude-opus-5-5` |
| Images | xAI `grok-imagine-image-2.0` (or OpenAI `gpt-image-2.6`) |
| Image checks (vision QA) | Anthropic `claude-sonnet-5-5` |

A job may override the image provider.

## Prices (`ai_price_book`) and usage (`ai_usage_events`)

**Seeded platform rates:**

| Model | Rate |
|---|---|
| Sonnet 5.5 | $2 in / $10 out per million tokens |
| Opus 5.5 | $4 / $20 per million tokens |
| Grok Imagine | $0.04 (medium) / $0.08 (high) per image |
| GPT Image | about $0.03 medium / $0.05 high per image |

On the Anthropic models, cache reads cost 0.05x the input rate and cache writes 1.25x. The OpenAI
Batch API is half price (`batch_multiplier` 0.5).

**Changing a price:** `app.set_ai_price` adds a new **version** for the agency (the platform owner
edits platform rates). Past usage keeps the price it was charged at (`price_id`).

**Logging a call:** `app.record_ai_usage` stores the tokens (input, output, cache read and write),
images, quality, whether it ran in a batch, and `cost_usd`, computed in the database by
`app.ai_cost`. A model with no price logs $0 and `priced: false`.

## Budgets (`ai_budgets`)

There's a monthly cap (USD) per client account. Months follow India time. An empty cap means no cap.

- **80%:** the first call that crosses it returns `warn_now`. The app emails the agency owners
  (`lib/ai-budget.ts`) and shows a warning wherever spend is shown.
- **100%:** `app.ai_check_budget` refuses new jobs with a clear error until the cap is raised.
  `metered()` checks before calling the provider, so nothing is spent.

## Calling models (`@asr/core` ai-gen)

- `metered(tx, ctx, call, onWarn)`: budget check, then the call, then the usage log.
- `generateText`:
  - **Anthropic:** the skill body, playbook and reference files go in `cachedSystem`, sent as a
    cached prefix (`cache_control` on the last block), so repeat calls bill cache reads at 0.05x.
  - **OpenAI, xAI and OpenRouter:** use the chat API. OpenAI reports cached tokens itself.
- `generateImage`: one image per call (xAI or OpenAI images API).
- `getSpend(tx, { agencyId, subAccountId? }, month?)`: totals by client account, person, project and
  model. Also served as JSON at `GET /api/ai/spend?agency=<id>&sub=<id>&month=YYYY-MM`.

## Not in PR A

Skills and their import script, the job queue, generators, the media library, vision QA, the Batch
path and the dashboard. A server-only usage function for background (batch) jobs comes with PR C.
