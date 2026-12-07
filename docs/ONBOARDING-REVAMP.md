# Client onboarding and projects revamp

Plan and record for folding **Client onboarding** and **Projects** into the client account's **Dashboard**
(Arhaan's brief, 7 Dec 2026). Builds on docs/PROJECTS.md (intake, projects) and the media library
(docs/AI-GENERATORS.md). Migrations for this work use numbers **0500–0529**.

## Goals

1. **Funnel type first.** A new client account gets a funnel type, not a project. The agency launches the project
   when it's ready; the project is named after the type and uses that type's template.
2. **One place.** The Dashboard page gets tabs: **Dashboard | Onboarding | Project overview | Space | Docs**. The
   separate "Client onboarding" and "Projects" menu items go away (their old addresses redirect).
3. **The intake is the onboarding.** The Onboarding tab is the intake form as a horizontal stepper wizard. The old
   "Your onboarding steps" list, the welcome / guide video steps and the Drive / assets / worksheet / Start here links
   are gone: everything is built in.
4. **Project overview is gated.** Visible but locked for the client until onboarding is complete.
5. **Space** is a Drive-like file area, and it *is* the media library (one system, one table).
6. **Docs** lists every client document grouped on the left, with the viewer / editor on the right.

## 1. Funnel types

| Value (DB) | Name | Project name |
|---|---|---|
| `free_webinar` | Free webinar | Free Webinar Funnel |
| `paid_webinar` | Paid webinar | Paid Webinar Funnel |
| `vsl_call` | VSL call booking | VSL Call Booking Funnel |
| `paid_vsl_call` | Paid VSL call booking | Paid VSL Call Booking Funnel |
| `long_form_call` | Long-form call booking | Long-form Call Booking Funnel |
| `cam` | CAM | CAM Funnel |
| `lead_magnet` | Lead magnet | Lead Magnet Funnel |

- `packages/core/src/project-templates.ts` holds the list and one task template per type. Every template starts with
  the same **Client Onboarding** phase, now only the seven things the intake collects: worksheet, logo, photos,
  testimonials, Meta access, payment gateway, domain. The paid variants add checkout / payment work; long-form adds the
  sales letter and application form; lead magnet adds the lead magnet, opt-in and delivery.
- Old values migrate: `VSL` → `vsl_call`, `Webinar` → `free_webinar`, `CAM` → `cam` (projects and the new account
  column). `isFunnelType` still accepts the old spellings from MCP callers and maps them.
- **Where it's stored:** `sub_accounts.funnel_type` (nullable, checked against the list). Set with
  `app.set_funnel_type(sub, type)` (SECURITY DEFINER, needs `app.can(sub, 'projects.edit')`), so it doesn't widen who
  can update `sub_accounts`.
- **New client account** dialog: "Start a project" becomes **Funnel type** (required for client accounts, "Decide
  later" allowed). No project is created. `createStarterProject` is removed; the MCP tool `create_client_account`
  takes `funnel_type` (and still accepts `project_template`, mapped to a funnel type) and no longer returns a project.
- **Launch project** (Project overview, people with `projects.edit`): creates "<Type> Funnel" in **Onboarding** with
  the template, managed by whoever launched it. The type can be changed any time; with a project, changing it offers
  to rebuild the board from the new template, keeping the Client Onboarding phase and its ticks.
- New project status **Ready to launch** (between Pending approval and Launched): on the agency board and tables.

## 2. Dashboard tabs

Routes (one layout with the tab bar, each tab its own page and loading state):

| Tab | Route | Who sees it |
|---|---|---|
| Dashboard | `/s/<id>/dashboard` | everyone with a module (widgets follow modules, as before). Clients also get a project card: progress, what's waiting on them, updates |
| Onboarding | `/s/<id>/dashboard/onboarding` | Client onboarding or Projects module |
| Project overview | `/s/<id>/dashboard/project` | Client onboarding or Projects module |
| Space | `/s/<id>/dashboard/space` | the media library's modules, or Client onboarding |
| Docs | `/s/<id>/dashboard/docs` | Project Studio, or Client onboarding (shared docs only) |

- Sidebar: "Client onboarding" and "Projects" are no longer listed (the modules and permissions stay: they decide
  who sees the tabs, and RLS still uses `onboarding` / `projects`). "Media library" stays in the sidebar and opens
  Space.
- Redirects: `/onboarding` and `/onboarding/intake` → Onboarding tab; `/projects` → Project overview;
  `/projects/<id>` → Project overview for that project (`?tab=intake` → the team's intake view);
  `/media` → Space. MCP links and emails point at the new addresses.

### Project overview

- No project yet: the funnel type (pick / change) and **Launch project** for the team; the client sees "Your project
  starts once onboarding is done".
- **Locked for the client** until onboarding is complete, meaning every task in the Client Onboarding phase is done
  (`summarizeProject().onboardingComplete`). The intake ticks those tasks itself (`syncIntakeSteps`); the team can
  tick one by hand (e.g. access given on a call). Locked view: a clear message, the checklist of what's missing with a
  link to the right Onboarding step, and a blurred preview. The team always sees the project, with a banner saying
  it's locked for the client and what's missing.
- Views: **List** (phases and tasks, the existing board component: tick, assign, edit), **Board** (columns To do /
  In progress / Waiting on client / Done), **Timeline** (phases as bars against due dates, with the road to launch).
  Status menu (Onboarding … Ready to launch … Launched) for the team; "Where it stands", team notes, delete.
- Removed: "Add a template", the client links card. The four link columns stay in the table (nothing is dropped);
  migration 0501 copies any set links into the project's team notes ("Important links") so they're still visible.
- More than one project: a switcher (newest active first).

## 3. Intake wizard (Onboarding tab)

- Horizontal stepper, one section at a time, Next / Back, step chips clickable, progress bar. Order: Your details,
  Your business, Your domain, Payment gateway, Meta access, A. Who you help, B. How you get them there, C. What makes
  you different, D. Offer and proof, (E. only without a paid programme), Files, Review & submit.
- Autosave as today (per section, 0.9 s after typing; flushed on Next / Back / leaving). The step reached is kept in
  `answers._wizard.step` so the client comes back to where they were.
- Example placeholders from Section A on (who you help, 2–3 client stories, Point A / B, method, pillars, offer).
- Pillars: four rows open by default, each with placeholders; more can be added (up to 12).
- Meta step: **Open Meta Business settings** (outbound link to business.facebook.com/settings/partners) and
  **Show me the process**: a dialog with the worksheet's steps, each with an illustration of the screen.
- Files step: the Space upload widgets for Logo, Coach images, Testimonials and Case studies.

## 4. Space (= media library)

One system: `media_assets` stays the table and Space (`/s/<id>/dashboard/space`) is its Drive-style view. The team's
**Media library** page lists the same files (plus the team-only Emails, Social and Other folders and Archived).

- Folder tabs: **Logo & brand** (`brand`), **Coach images** (`coach_images`), **Testimonials**, **Case studies**
  (`case_studies`), **Image ads**, **LMS banners** (`lms_banners`, the brief's "Endless banners"), **Product boxes**,
  and **Onboarding responses** (the form's answers, read from `client_intake`, never a stored file).
- Nested folders: table `media_folders` (tenant table: RLS, audit, updated_at) with `folder` (the library folder) and
  `parent_id`; `media_assets.folder_id` puts a file in one. A trigger keeps a folder in its parent's library folder,
  never inside itself, and a file in a folder of its own library folder. Storage paths don't change when files move.
  Deleting a folder moves what was in it up a level.
- File types: images (10 MB, checked by their bytes), MP4 / MOV (50 MB, straight from the browser) and PDF (10 MB,
  checked for `%PDF-`). No SVG or office files: the bucket is public and those can carry scripts or macros.
- Preview (image, video, PDF inline), download (`?download=<name>`), rename, move (to another Space folder or a folder
  inside), delete (archive: the Media library's Archived view brings it back), multi-file upload and drag and drop.
- Clients (Client onboarding) see every Space folder of their account, the team's deliverables included, upload into
  any of them and rename, move or delete what they added (`app.space_can`, `app.space_folder`, `app.space_upload_can`).
  This replaces the onboarding-only policies of 0284. The team keeps full access through `app.media_can`.
- Onboarding uploads land in their folder: logo → Logo & brand, photos → Coach images, testimonials → Testimonials.
  Migration 0503 moves earlier onboarding photos from Brand to Coach images.
- Secrets never go in Space: logins are sealed by the onboarding form.

## 5. Docs

- Built on Project Studio items (`studio_items`); no second document store.
- New columns: `doc_group` (`funnel`, `ads`, `emails`, `assets`, `strategy`, `other`; defaulted from the item type)
  and `client_visible` (shared with the client).
- Left: groups with their documents, search, "New doc" (team). Right: the document, editable by the team (title,
  text blocks, autosave), status badge, "Share with client" switch, link to the Project Studio review page.
- Clients see shared docs read-only (policy for the Client onboarding module on `client_visible` rows).

## Data kept

- Intake answers, logins, uploads, projects, phases, tasks, notes and update reads are untouched (only renamed
  funnel types and the moved onboarding photos).
- The watch-video steps on existing projects stay as tasks but stop gating onboarding (`is_onboarding = false`).
- Project link columns stay; their values are copied into team notes.

## PRs

1. Plan + funnel types, no auto project, Launch project, Ready to launch. Migrations 0500, 0501.
2. Dashboard tabs, sidebar, redirects, Project overview (locked, list / board / timeline).
3. Intake wizard.
4. Space (migrations 0502, 0503).
5. Docs (migration 0504).

Each PR: unit / RLS tests, an e2e spec, typecheck, then merge.

## Status

| PR | What | Migrations | State |
|---|---|---|---|
| 1 | Funnel types, Launch project | 0500, 0501 | merged (#417), applied in prod |
| 2 | Dashboard tabs, Project overview (lock, list / board / timeline, status), redirects | none | #419 |
| 3 | Onboarding wizard (stepper, examples, four pillar rows, Meta guide) | none | in progress |
| 4 | Space (folders, PDFs, the client's own files, onboarding responses) | 0502, 0503 | tested |
