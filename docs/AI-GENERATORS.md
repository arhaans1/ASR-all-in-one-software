# AI generators (CAM)

Project Studio generators create CAM sales pages, product mockups, LMS banners and Meta image ads
inside a client account. The agency team runs them; only the agency owner edits skills. Every call
is logged with its real cost, and each client account can have a monthly cap.

Built in four PRs: **A** providers, keys, prices, usage, caps; **B** skills, the job queue, copy and
page generators; **C** image generators and the media library; **D** budgets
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

## Skills (PR B, `ai_skills`)

A skill is a system prompt plus text reference files, versioned.

- **Defaults and overrides:** the platform's defaults have no agency. An agency's own versions
  override them, and only its owner edits them (`ai_skills.manage`, owner-only). Agency → AI settings →
  **AI skills** saves a new version; reference files and dependencies carry over.
- **Old versions stay**, so jobs are reproducible: a job records the skill version it used.
- **Dependencies:** `depends_on` pulls other skills' text in. Both copy skills use
  `cam-persuasion-playbook`.
- **Cached prefix:** the skill body and the reference files (and its dependencies') are sent as the
  cached prefix on every call.
- **Binary assets** (layout references and the like) live in Storage at `ai-skills/{slug}/v{n}/...`.

### Importing a skill version

```
DATABASE_URL=… pnpm --filter @asr/core exec tsx scripts/import-ai-skills.ts <folder> [--agency <agency id>]
```

`<folder>` is one skill folder (`SKILL.md` with `name:` in its front matter, plus `references/` and
`assets/`), or a folder of them. Each import adds a new version. Without `--agency`, the skills become
the platform defaults. Assets upload to Storage when `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are set.

The six skill slugs: `cam-persuasion-playbook`, `cam-sales-page-copywriting`,
`cam-image-ad-copywriting`, `ghl-sales-page`, `cam-digital-product-mockup-creator`,
`cam-image-ad-designer`. No skill text ships in the repo; the PM supplies the approved pack.

## CAM inputs

There's one "CAM inputs" document per funnel (Project Studio → Generators → CAM inputs). It's
pre-filled from the funnel's settings (price, WhatsApp group, host) and editable.

**Fields:**
- course name, unique mechanism (UM) name, price (₹699 default);
- guarantee;
- module titles (exact, in order), bonus titles;
- origin story, credentials with hard numbers;
- testimonials;
- buyer notes, next programme;
- VSL URL, WhatsApp and course/community login links;
- logo, brand colours, fonts, coach photos.

**Missing required fields** stop a job before it starts, with a checklist. Nothing is invented. The
four standard inclusions (Community Access, Weekly Calls With the Coach, Mobile App Access, the
Complimentary 1:1 Assessment Call) are always added. They get no product box and no LMS banner.

## Jobs (`ai_jobs`) and the runner

**Statuses:** queued, running, needs_review, revising, completed, failed, cancelled.

**Starting a job:** `app.enqueue_ai_job` checks `project_studio.generate`, the budget, the skill, and
(for page builds) that the funnel's sales copy is **approved**.

**The runner:**
- It's `/api/ai/jobs/run`: up to 4 minutes, `CRON_SECRET`, kicked by the minute tick and right after
  a job starts.
- It works as `app_service` through `app.ai_jobs_claim`, `app.ai_job_context`,
  `app.ai_job_record_usage` (charged to whoever started the job) and the save, write and finish
  functions.
- Each step is one model call, and progress is saved in `state` after it.
- A stalled job (no progress for 15 minutes) is picked up again.
- At the budget cap the job stops with a clear error.

**Revise** takes free-text feedback and re-runs from the last accepted copy, not from scratch.

| Generator | Steps | Output |
|---|---|---|
| Sales page copy | Sonnet draft (skill and playbook in the cached prefix), Sonnet score against the playbook's hard gates, then up to 2 rewrites until the score is 90+ (otherwise it shows the score and the weak sections) | A `sales_page_copy` document: structured `data` (headline, subhead, checkpoints, NO line, sections, modules, bonuses, value stack, FAQ, pricing, guarantee, CTA) plus a readable view |
| Image ad copy | Same loop, 5 concepts by default | An `ad_copy` document: per concept, on-image copy, primary text and 2 to 3 Meta headlines (structured for the image-ad designer in PR C) |
| Sales and thank-you pages | Opus builds the sales page, then the thank-you page, on our section types, from the **approved** copy only (`app.ai_job_approved_doc`, frozen at approval) | The CAM funnel's `sales` and `welcome` pages are updated **as drafts** (`app.ai_job_write_page` never touches `published_content`). Every sales-page button opens the funnel's opt-in popup. The thank-you page has the WhatsApp and course-login buttons and a value-stack recap |

House style is enforced in code too: no em dashes (`noEmDashes`), and fourth-grade direct-response
copy with no invented claims (in every prompt).

## Documents, versions, review

- Generated copy is a Project Studio item that the client reviews on the P6 rails.
- Every change keeps the previous version (`studio_item_versions`, by trigger). Editors restore any
  version from the item page.
- Send-for-review freezes the content **and** the structured data. Page builds read only the frozen,
  approved data.

## Skipped (and why)

These skill steps are skipped, or replaced by in-app equivalents:

| Skill step | Instead |
|---|---|
| Drive intake and upload | Project files (CAM inputs, documents, media library) |
| GHL form-embed parser and image-replace guides | Our popup form and media library |
| House-style Word docs | The structured document plus readable view |
| `cutout.py` / rembg, `make_vsl_thumbnail.py` | The image provider's edit endpoint, or a user-supplied transparent PNG |
| Headless-browser QA | The page editor preview |
| Branded legal pages | The app's privacy and terms pages are linked |

## Not yet

- Image generators, the media library, vision QA and the Batch path (PR C).
- The budgets dashboard (PR D).
- "AI rewrite this section".
- Nurture sequences, and Drive import via Google Picker.
