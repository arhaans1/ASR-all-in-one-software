# AI generators (CAM)

Project Studio generators create CAM sales pages, product mockups, LMS banners and Meta image ads
inside a client account. The agency team runs them; only the agency owner edits skills. Every call
is logged with its real cost, and each client account can have a monthly cap.

Built in four PRs: **A** providers, keys, prices, usage, caps; **B** skills, the job queue, copy and
page generators; **C** image generators and the media library; **D** budgets
dashboard.

## Who can do what

| Action | Needs |
|---|---|
| Save or remove provider keys, change routing, prices, caps | `ai_settings.manage` (agency owner and admin) |
| Run a generator in a client account | `project_studio.generate` there. It's super-admin-only: the platform owner switches it on for the agency (Agency → Roles), then agency owner and admin roles carry it; clients get it only one person at a time. It's already on for ASR's own agency (migration 0112) |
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
| Images | OpenAI `gpt-image-2.6`, including Batch (Arhaan's decision; xAI `grok-imagine-image-2.0` can still be picked) |
| Image checks (vision QA) | Anthropic `claude-sonnet-5-5` |

A job may override the image provider.

When the agency hasn't changed a job type and the default provider has no key (its own, or the platform's
fallback keys), the job uses the first provider that has one, in the order Anthropic, OpenAI, xAI, OpenRouter:
xAI `grok-4` (text and image checks) and `grok-imagine-image-2.0` (images), OpenAI `gpt-5` / `gpt-image-2.6`,
OpenRouter `openai/gpt-5` (no images). So an agency with only an xAI key runs every job (`pickRoute` in
`packages/core/src/ai-gen/catalog.ts`). A route the agency picked is always kept; without its key the job stops
and says which key to add.

"Generate with AI" (`project_studio.generate`) is a super-admin-only permission. Starting a job without it says
so, and that the platform owner turns it on for the agency in Agency → Roles.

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
  **AI skills** saves a new version; reference files, dependencies and the asset folder (layout images)
  carry over from the version it was edited from.
- **Old versions stay**, so jobs are reproducible: a job records the skill version it used.
- **Dependencies:** `depends_on` pulls other skills' text in. Both copy skills use
  `cam-persuasion-playbook`.
- **Cached prefix:** the skill body and the reference files (and its dependencies') are sent as the
  cached prefix on every call.
- **Binary assets** (layout references and the like) live in the private `ai-skills` bucket at
  `{slug}/v{n}/...` (an agency's own imports at `{slug}/agency-{agency id}/v{n}/...`, so they never overwrite
  the platform's). `storage_prefix` records the folder as `ai-skills/{slug}/v{n}/`; the runner drops the
  leading bucket name when it lists and reads the files.

### Importing a skill version

```
DATABASE_URL=… pnpm --filter @asr/core exec tsx scripts/import-ai-skills.ts <folder> [--agency <agency id>]
```

`<folder>` is one skill folder (`SKILL.md` with `name:` in its front matter, plus `references/` and
`assets/`), or a folder of them. Each import adds a new version. Without `--agency`, the skills become
the platform defaults. Assets upload to Storage when `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are set.

The seven skill slugs: `cam-persuasion-playbook`, `cam-sales-page-copywriting`,
`cam-image-ad-copywriting`, `ghl-sales-page`, `cam-digital-product-mockup-creator`,
`cam-image-ad-designer`, `cam-nurture-sequence-creator`. No skill text ships in the repo. A skill whose front matter says
`name: persuasion-playbook` imports as `cam-persuasion-playbook`.

**Imported in prod (2 Dec 2026), platform defaults v1:**
- All six skills are active: `cam-persuasion-playbook`, `cam-sales-page-copywriting`,
  `cam-image-ad-copywriting`, `ghl-sales-page`, `cam-digital-product-mockup-creator` and
  `cam-image-ad-designer`.
- The first five came from the org's synced skill pack. `cam-image-ad-designer` lives in this repo at
  `skill-pack/cam-image-ad-designer/`.
- The text was checked against the source files with sha256.
- Binary assets (icons, the GHL HTML template) were not uploaded; the runner doesn't use them.
- A display name in front matter (the designer's "CAM Image Ad Designer") imports under its slug.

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

**Runs, pauses and retries** (migration 0354):
- A run stops starting new steps when less than 100 seconds of its 4 minutes are left and puts the job back in the
  queue (`app.ai_job_requeue`). That pause is not a failed try: `attempts` goes back down by one.
- The same run doesn't pick that job up again (`app.ai_jobs_claim(limit, skip)` skips the jobs it paused); the next
  run carries on from the saved `state`. Before this, a run re-claimed the job it had just paused, paused it at once
  and burned all 8 tries, so multi-image jobs stopped part way.
- A job that has used its 8 tries (`attempts >= 8`) is **stuck**: still queued or revising, or running with no
  progress for 15 minutes. The Studio list and the job page show it as "stuck" with **Retry** (`app.retry_ai_job`,
  `project_studio.generate` and the budget checked): tries go back to 0 and it carries on from where it stopped;
  nothing it made is lost.

**Revise** takes free-text feedback and re-runs from the last accepted copy, not from scratch.

| Generator | Steps | Output |
|---|---|---|
| Sales page copy | Sonnet draft (skill and playbook in the cached prefix), Sonnet score against the playbook's hard gates, then up to 2 rewrites until the score is 90+ (otherwise it shows the score and the weak sections) | A `sales_page_copy` document: structured `data` (headline, subhead, checkpoints, NO line, sections, modules, bonuses, value stack, FAQ, pricing, guarantee, CTA) plus a readable view |
| Image ad copy | Same loop, 5 concepts by default | An `ad_copy` document: per concept, on-image copy, primary text and 2 to 3 Meta headlines (the image-ad generator reads the approved version) |
| Sales and thank-you pages | Opus builds the sales page, then the thank-you page, on our section types, from the **approved** copy only (`app.ai_job_approved_doc`, frozen at approval) | The CAM funnel's `sales` and `welcome` pages are updated **as drafts** (`app.ai_job_write_page` never touches `published_content`). Every sales-page button opens the funnel's opt-in popup. The thank-you page has the WhatsApp and course-login buttons and a value-stack recap |

House style is enforced in code too: no em dashes (`noEmDashes`), and fourth-grade direct-response
copy with no invented claims (in every prompt).

## Nurture sequences

Generators → **Nurture sequences** (job kind `nurture`, skill `cam-nurture-sequence-creator` with the playbook as a
dependency). No funnel is needed; it reads the CAM inputs. **Required:** course name, coach name, module titles. The
CAM inputs also have **Module that unlocks the assessment call** (default 3).

- **One call per part, saved after each:** recovery emails (15), buyer emails 1 to 10 and 11 to 20, the assessment
  unlock sequence (4 emails + 1 WhatsApp), the call-booking sequence (4 touchpoints, each an email and a WhatsApp
  message) and the WhatsApp group posts (pinned welcome + six weeks of four: poll, value, weekly call, reflection).
  A run that hits the time limit picks up at the next part.
- **Output:** one `nurture_sequence` document (structured `data` plus a readable view) on the review rails like the
  other copy.
- **Links** are our custom values: `{{custom_values.landing_page}}`, `community_link`, `whatsapp_link`, `weekly_call`,
  `assessment_booking_link` (the document's first line lists them; set them under Custom values). Individual emails
  greet with `{{contact.first_name}}`; group posts never do.
- **Call-booking copy uses the booking-message fields** (`{{first_name}}`, `{{date_time}}`, `{{meeting_link}}`): the
  runner rewrites the skill's GHL appointment tags, so C1 to C4 paste straight into the assessment calendar's
  confirmation and reminders (docs/CALENDARS.md).
- **Revise:** one small call reads the feedback and names the parts it touches; only those are rewritten (from the
  current copy, with the feedback). Parts a failed run never finished are written too.
- **Create draft automations** (card under the document, admins with Automations; MCP `create_nurture_automations`):
  turns the document's sequences into automations that stay **off** until someone turns them on
  (`createNurtureAutomations` in `ai-gen/nurture-automations.ts`, as the signed-in person):

  | Automation | Trigger | Steps | Exit |
  |---|---|---|---|
  | Recovery emails | Form submitted (the picked opt-in forms, or any) | wait 2 hours, then an email every 3 days (Day 0 … 42) | They pay |
  | Buyer emails | Payment received (the picked course product, or any) | Days 1 to 5 daily, 7 to 15 every two days, then every three days to 45 | |
  | Assessment unlock | Course module completed (the picked course and unlock module) | U1 email + WhatsApp, then U2 to U4 a day apart | They book |
  | Call booking | Appointment booked (the picked calendar, or any) | C1 email + WhatsApp, then "wait until 24 hours / 1 hour / 5 minutes before the appointment" (skip the messages if that time has passed) before C2, C3, C4 | |

  Emails are designed emails (one text block per paragraph) so the preview line is kept; "Hi {{contact.first_name}}"
  becomes `{{contact.first_name | there}}`. WhatsApp messages go by WhatsApp (QR), the Cloud API (free text, only
  within 24 hours of the contact's last message) or are left out. Call-booking copy is switched back to
  `{{appointment.start_time}}` and `{{appointment.meeting_location}}`, which automations fill from the contact's next
  booked appointment (`app.workflow_appointment`, preferring the trigger's calendars). Missing link custom values are
  created empty (folder "Nurture"). It uses the generated sequences (`data`), not edits made to the document text.
  The WhatsApp group posts stay in the document (posted by hand). The calendar's own confirmation and reminders can
  stay off for that calendar, or keep them short, so people don't get both.

## Documents, versions, review

- Generated copy is a Project Studio item that the client reviews on the P6 rails.
- Every change keeps the previous version (`studio_item_versions`, by trigger). Editors restore any
  version from the item page.
- Send-for-review freezes the content **and** the structured data. Page builds read only the frozen,
  approved data.

## Image generators (PR C)

Three more job kinds run on the same queue: `mockups`, `lms_banners` and `image_ads`. Each needs a
funnel (the project) and the logo in CAM inputs (a public https link, ideally a transparent PNG).

**What each one makes.** The inventory comes from the inputs, so titles are exact and nothing is
invented. The four standard inclusions get no box and no banner.

| Generator | Images | Saved to |
|---|---|---|
| Product mockups | One portrait 3D box per module and per bonus (1024x1536), then the mega bundle (1536x768, about 2:1: one row of upright boxes on a shared baseline, devices behind, laid out from the skill's layout reference). The first module box is the **master**: every later box is drawn with it and the real logo as references . Drawn on plain white and saved as **transparent PNGs** (`cutoutBackground`: the white joined to the edges is cleared, white on the box stays; the bundle is also trimmed to its contents), so they sit on any page or pop-up header without a white box | Product Boxes, roles `module_box:<n>`, `bonus_box:<n>`, `mega_bundle` |
| LMS banners | Exactly 1280x720: one for the course, one per module and one per bonus. No prices or CTAs. Only after a mockups job for the funnel has finished; drawn in the master box's style | LMS Banners, roles `lms_banner:course`, `lms_banner:module:<n>`, `lms_banner:bonus:<n>` |
| Meta image ads | Every concept from the **approved** `ad_copy` document, recomposed three times: 1:1 1080x1080, 4:5 1080x1350, 9:16 1080x1920 (headline, price, CTA, logo and face kept out of the top 14% and bottom 35%). The 4:5 and 9:16 versions use the accepted square as a reference; coach photos lock the likeness (with none, no person is shown) | Image Ads, roles `ad:<concept>:<1x1/4x5/9x16>` |

**Steps for each job:**
1. One planning call (the skill in the cached prefix) writes a shared style and one prompt per image.
2. Then, one image per step:
   1. Generate the image (one per API call), with its references.
   2. Fit it to the exact pixels: Lanczos resize to cover, then centre crop. Never stretched.
   3. On flat designs (banners and ads), place the **real logo** on top, so it can't be redrawn wrong.
   4. A cheap Sonnet vision check looks at a small copy of the image, the logo and the master. It
      checks the exact title and text, the logo, consistency, artifacts and (for 9:16) the safe zones.
   5. If the check fails, the image is redone with the problems listed (up to 2 repairs). After that
      it's saved and **flagged** for the user.
   6. **9:16 safe zone** (Meta Stories and Reels cover the top 14%, the bottom 20% and the edges, `STORY_SAFE`):
      the 9:16 prompt asks for background only in the top 15% and bottom 25%, with every word, the price and the
      CTA in the middle band at least 13% in from the sides (OpenAI draws 2:3, so about 8% of each side is trimmed
      when it's fitted to 9:16). The check answers `safe_zone` separately. A 9:16 that fails it is remade with the
      fix up to 2 more times (`SAFE_ZONE_RETRIES`, not counted as repairs). If it still fails, the whole design,
      logo included, is shrunk into the safe area over a blurred, darker copy of itself (`fitSafeZone`, `safeFit`
      on the item), checked once more, and saved.
3. Images are saved to the `media` bucket and the library (`app.ai_job_save_asset`). Progress is
   saved after each image.

**Sizes per provider** (`sizeFor`):
- GPT Image 2 models take any WIDTHxHEIGHT in multiples of 16, so 4:5 and 1280x720 are asked for
  natively (for example 1088x1360, then trimmed to 1080x1350).
- Older OpenAI image models get the nearest standard size.
- xAI gets the nearest `aspect_ratio` (1:1, 3:4, 4:3, 9:16, 16:9). With reference images, xAI is
  called on its edit endpoint with data URLs.

**Review on the job page:**
- Each image shows its size, check result and quality.
- **Redo selected** (with an optional note) re-runs only those images. Accepted images stay
  (`app.redo_ai_images`).
- **Approve: render high quality** re-renders the chosen images at high quality and replaces the
  library file. The medium draft is kept in `draft_path` (`app.approve_ai_images`).
- The job is `completed` once every image is high quality.

**Batch, cheaper, later** (OpenAI, the default image provider; half price via `batch_multiplier`):
- Masters (the first box, the course banner, each concept's square) run straight away.
- The rest go to the OpenAI Batch API together: `/v1/images/edits` with the references as URLs, or
  `/v1/images/generations` when there are none.
- The job waits (`run_after`, checked every few minutes, `app.ai_job_wait`). When the batch
  finishes, each image is fitted, checked and saved like the others.
- If the provider rejects or expires the batch, the remaining images are made straight away and the
  job page says so.

## Media library (`media_assets`, bucket `media`)

- **Where:** `/s/<account>/media`, in the sidebar after Project Studio (or Pages & websites, Broadcasts or
  Automations, whichever comes first). It's open to people with Project Studio, Pages & websites,
  Conversations, Automations, Social planner or Meta Ads in that account (`app.media_can`; Meta Ads since
  `0271`, for ad creatives); email senders use it for email images
  (docs/EMAIL-TEMPLATES.md "Images"). Clients with only the onboarding form see and add files in the
  Space folders (docs/ONBOARDING-REVAMP.md §4, migration 0503).
- **Folders:** Logo & brand, Coach images, Testimonials, Case studies, Product boxes, LMS banners, Image ads (the
  Space folders, which can hold folders inside them), Emails, Social, Other. PDFs are allowed too (Space uploads).
- **Each file has:** a name, tags, dimensions, a generated flag, `job_id`, a role and a quality.
- **Uploads:** PNG, JPEG, WebP or GIF, up to 10 MB. They are written with the person's own session,
  so Storage RLS applies. People may insert only their own uploads; generated rows come only from
  the runner.
- **Archive** hides a file, and it can be brought back. Nothing is deleted.
- The bucket is public-read, because images appear on published pages. Files live under
  `<sub_account_id>/<folder>/...`. The runner writes generated files with `SUPABASE_SECRET_KEY` (a
  background job with no user).
- **Insert into a page:** every image field in the page editor has a **Library** button.
- **Generate page** (the page build) gets the funnel's library images (mockups, bundle, Brand and
  Testimonials folders) as the only image URLs it may use.

## Spend dashboard (PR D)

| Screen | Who | Shows |
|---|---|---|
| Agency → **AI spend** (`/agency/<id>/ai/spend`) | Agency members | Month to date (pick any of the last 6 months) versus the previous month, calls, images, spend per day, every client account against its cap, by project (funnel), by person, the most expensive jobs and by model |
| Project Studio → **AI spend** (`/s/<account>/project-studio/spend`) | People with Project Studio in that account | The same for that account, with its budget meter |
| Job page | People with Project Studio | A cost breakdown: every call with its model, tokens or images, Batch flag and cost |

- **The 80% banner** appears on the agency spend page and on Project Studio. Over 100% it says new jobs are stopped. (The owners' email at 80% is from PR A.)
- **CSV export** (`/api/ai/spend/csv?agency=&sub=&month=`) has one row per call. Row-level security decides which rows each person gets, and cells that look like spreadsheet formulas are neutralised.
- **What's charged:** usage is charged to whoever started the job, and every amount uses the price book in force at the time of the call.

## MCP connector

The same steps work from Claude (or any MCP client) through the app's connector, as the signed-in person. The
tools need Project Studio in that client account; the database still checks `project_studio.generate` and the
budget, and the runs are paid with the account's own AI keys (the tool descriptions ask the AI to confirm first).

| Tool | Does |
|---|---|
| `get_cam_inputs` | The funnel's CAM inputs and, for each generator, what's still missing |
| `save_cam_inputs` | Changes only the fields given (`patchCamInputs`) |
| `start_generator` | Starts `sales_copy`, `ad_copy`, `page_build`, `mockups`, `lms_banners` or `image_ads` from the saved inputs (`batch` for images) |
| `list_generator_jobs` | Recent runs (optionally for one funnel) with status and cost |
| `get_generator_job` | Status and step, cost, playbook score, and outputs: the copy document, the draft page ids, or each image's key, status, problems and link |
| `revise_generator_job` | A revision of a copy or page-build run with feedback |
| `redo_generator_images` / `approve_generator_images` | Remake some images with a note / approve them for the high-quality version |
| `cancel_generator_job` | Stops a queued or running job |
| `retry_generator_job` | Puts a stuck job (all tries used) back in the queue; it carries on from where it stopped |
| `send_document_for_review` / `review_document` | Sends a generated document (e.g. ad copy) for review / approves it or asks for changes, as on the document's page (approved ad copy is what the image-ad generator reads) |
| `create_nurture_automations` | Draft (off) automations from a nurture document: recovery, buyer, assessment unlock, call booking |

Every job tool checks the job is in the client account it was asked about.

## Import from Google Drive

Off until the three `NEXT_PUBLIC_GOOGLE_PICKER_*` variables are set (the buttons don't show
without them). Everything Google-related happens in the person's browser:

- **Project Studio → "Import from Drive"**: pick up to 10 Google Docs, Sheets, Slides or plain text
  files. The browser exports each as text (Docs and Slides as plain text, Sheets as CSV) and sends
  only the text to `importDriveDocsAction`, which makes one draft per document
  (`importStudioDocuments`: paragraphs become blocks, very long paragraphs are split, and at most
  200,000 characters per document are kept).
- **Media library → "From Drive"**: pick images (up to 10 MB each). The browser downloads them and
  uploads them through the normal upload action with the person's own session, into the folder
  that is open.

The person signs in to Google in a popup and grants `drive.file`, which only reaches the files they
pick. The short-lived access token stays in the browser (kept about 45 minutes so a second import
doesn't ask again); the server never sees it, stores no Google tokens and holds no Google secret.

Setup (free, in the same Google Cloud project as docs/GOOGLE_OAUTH.md, or a new one):

1. Enable the **Google Picker API** and the **Google Drive API**.
2. Create an **API key** and restrict it to the Picker API and to the app's addresses (HTTP referrers
   `https://<app>/*` and each agency app domain, or leave the referrer list empty if agencies keep
   adding domains).
3. Create (or reuse) an **OAuth client (Web application)** and add the app's addresses as
   *Authorised JavaScript origins*. Add the `drive.file` scope on the consent screen; it is not a
   restricted scope, so verification is the light kind.
4. Set `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`, `NEXT_PUBLIC_GOOGLE_PICKER_CLIENT_ID` and
   `NEXT_PUBLIC_GOOGLE_PICKER_APP_ID` (the project number, from the Cloud console's dashboard) in
   Vercel and redeploy. These are public by design: the key is limited by its restrictions, not by
   secrecy.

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

- "AI rewrite this section".
