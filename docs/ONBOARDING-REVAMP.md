# Client onboarding and projects revamp

Plan and record for folding **Client onboarding** and **Projects** into the client account's **Dashboard**
(Arhaan's brief, 7 Dec 2026). Builds on docs/PROJECTS.md (intake, projects) and the media library
(docs/AI-GENERATORS.md). Migrations for this work use numbers **0500–0529**.

## Goals

1. **Funnel type first.** A new managed client account gets a funnel type and, from it, its project straight away
   ("Project on creation" below); the project is named after the type and uses that type's template.
2. **One place.** The Dashboard page gets tabs: **Dashboard | Onboarding | Project overview** (the Library and docs live in the sidebar's Library). The
   separate "Client onboarding" and "Projects" menu items go away (their old addresses redirect).
3. **The intake is the onboarding.** The Onboarding tab is the intake form as a horizontal stepper wizard. The old
   "Your onboarding steps" list, the welcome / guide video steps and the Drive / assets / worksheet / Start here links
   are gone: everything is built in.
4. **Project overview is open.** The client sees it from the start; what onboarding still needs is listed on top.
5. **Library** is a Drive-like file area, and it *is* the media library (one system, one table).
6. **Docs** lists the account's native docs (they live in Library folders) and opens the editor.

## 1. Funnel types

| Value (DB) | Name | Project name |
|---|---|---|
| `free_webinar` | Free webinar | Free Webinar Funnel |
| `paid_webinar` | Paid webinar | Paid Webinar Funnel |
| `vsl_call` | VSL call booking | VSL Call Booking Funnel |
| `paid_vsl_call` | Paid VSL call booking | Paid VSL Call Booking Funnel |
| `long_form_call` | Long-form call booking | Long-form Call Booking Funnel |
| `paid_long_form_call` | Paid long-form call booking | Paid Long-form Call Booking Funnel |
| `cam` | CAM | CAM Funnel |
| `lead_magnet` | Lead magnet | Lead Magnet Funnel |
| `lead_gen` | Lead generation | Lead Generation Funnel |
| `blank` | Start from scratch | Custom Funnel |

- `packages/core/src/project-templates.ts` holds the list and one task template per type. Every template starts with
  the same **Client Onboarding** phase, now only the seven things the intake collects: worksheet, logo, photos,
  testimonials, Meta access, payment gateway, domain. The paid variants add checkout / payment work; long-form adds the
  sales letter and application form; lead magnet adds the lead magnet, opt-in and delivery.
- Old values migrate: `VSL` → `vsl_call`, `Webinar` → `free_webinar`, `CAM` → `cam` (projects and the new account
  column). `isFunnelType` still accepts the old spellings from MCP callers and maps them.
- **Where it's stored:** `sub_accounts.funnel_type` (nullable, checked against the list). Set with
  `app.set_funnel_type(sub, type)` (SECURITY DEFINER, needs `app.can(sub, 'projects.edit')`), so it doesn't widen who
  can update `sub_accounts`.
- **New client account** dialog: **Funnel type** (required for managed client accounts; the agency's first type is
  picked for you).
- **Project on creation.** A managed client account is created with its project in the same step
  (`createClientAccount` in `packages/core/src/onboarding.ts`, which calls `launchProjectIfNone`): "<Type> Funnel" in
  **Onboarding** with the type's template, managed by whoever created the account, and the dialog lands on that
  project. Self-managed and internal accounts get none. A managed client account without a project (made before this,
  or from a template) gets it launched as soon as a funnel type is set (Project overview card or MCP
  `set_funnel_type`). A refusal (plan without Projects, no `projects.edit`) leaves the account without a project and
  doesn't fail the create. MCP `create_client_account` does the same in one call and also takes `kind`,
  `onboarding_lock`, `owner_email` / `owner_name` (the owner is on the account at once, with a welcome email), `plan_id` and `template_id`; it
  returns the project and the owner.
- **Launch project** (Project overview, people with `projects.edit`) is still there for an account without a project:
  it creates "<Type> Funnel" in **Onboarding** with
  the template, managed by whoever launched it. The type can be changed any time; with a project, changing it offers
  to rebuild the board from the new template, keeping the Client Onboarding phase and its ticks.
- New project status **Ready to launch** (between Pending approval and Launched): on the agency board and tables.

### Built-in funnel types

The approved checklists (December 2026) are the built-in source of truth (`PROJECT_TEMPLATES`, and so
`BUILTIN_FUNNEL_TYPES`): every new client account created with a funnel type, and every project created or launched
from one, gets these phases and tasks while its agency uses the built-in list. Projects that already exist keep their
tasks (nothing is rebuilt); agencies that customised their list keep theirs (they can "Add" Paid long-form call
booking).

- **Client Onboarding** (every type, 7 required client steps the onboarding form ticks): fill in the onboarding form,
  upload your logo, upload your photos, upload testimonials & case studies, give us Meta Ads access, share your
  Razorpay keys or login, share your domain login or DNS access.
- **Research & Strategy** (every type, due 3 days after onboarding): welcome call, market research, audience and
  customer research, competitor research.
- **Phase 2** (due 3 days after onboarding): Webinar Creation (offer, script, PPT, client approval, landing-page copy,
  nurture and reminder copy; the paid webinar adds order bump and upsell copy), VSL & Offer Creation (offer, VSL script,
  landing page copy, nurture copy, the qualification questionnaire, client approval last; the paid VSL adds the paid
  booking offer and checkout copy), Offer & Copy Creation for long-form (offer, the sales letter, the ad scripts, ad
  copy and sequences, the questionnaire, client approval last; the paid one adds the checkout copy). CAM's Course
  Creation is due 5 days after approval. Lead magnet, Lead generation and Start from scratch keep their own copy phase
  and a separate **Client Approval** phase (no due date).
- **Ad Creatives** (due 5 days after approval): video ad scripts, image ad copy, image ad creatives (long-form: image
  ad creatives only; CAM: Copy & Creatives).
- **Funnel Build** (due 5 days after approval): webinars use **YouTube Live setup** (no Zoom integration task); call
  types use calendar integration, or the paid booking calendar (payment before the call) with the payment gateway and
  test payment for the paid ones, plus the qualification form with DQ logic and the nurture setup.
- **Recording** (client, no due date) and **Launch** (no due date): connect Google, WhatsApp, Google Meet and Zoom,
  complete software payment, provide software-access demo (client); set up Pixel dataset and Microsoft Clarity, set up
  and launch the ad campaign (team).
- Task counts after onboarding: free webinar 23, paid webinar 25, VSL 24, paid VSL 26, long-form 20, paid long-form
  22, CAM 26, lead magnet 21, lead generation 19, start from scratch 17 (`packages/core/test/projects.test.ts`).
- Task keys stay on the tasks features look up: `approve_copy` (`approve_course_outline` for CAM), `record_vsl`,
  `record_video_ads`, `record_webinar` (new: a recorded webinar; tick it off when going live), `record_course_videos`,
  `connect_accounts`, `software_payment`, `ghl_handover`, `clarity_setup`.
- Paid long-form call booking (migrations 1424 and 1425): its own builder type `paid_long_form_call` (docs/FUNNELS.md),
  allowed by `funnels_type_check`, `app.funnel_type_check` and `app.funnel_type_ok`. 1425 also adds Lead generation and
  Start from scratch to `app.funnel_type_ok`'s built-in list, which 0636 had missed.

## 2. Dashboard tabs

Routes (one layout with the tab bar, each tab its own page and loading state):

| Tab | Route | Who sees it |
|---|---|---|
| Dashboard | `/s/<id>/dashboard` | everyone with a module (widgets follow modules, as before). Clients also get a project card: progress, what's waiting on them, updates |
| Onboarding | `/s/<id>/dashboard/onboarding` | Client onboarding or Projects module |
| Project overview | `/s/<id>/dashboard/project` | Client onboarding or Projects module |

- Sidebar: "Client onboarding" and "Projects" are no longer listed (the modules and permissions stay: they decide
  who sees the tabs, and RLS still uses `onboarding` / `projects`). The sidebar item is now "Library". There's no Docs
  tab or sidebar item: docs and sheets are Library files (docs/SHEETS.md "In the Library").
- Redirects: `/onboarding` and `/onboarding/intake` → Onboarding tab; `/projects` → Project overview;
  `/projects/<id>` → Project overview for that project (`?tab=intake` → the team's intake view);
  `/dashboard/space` → Library. MCP links and emails point at the new addresses.

### Project overview

- No project yet: the funnel type (pick / change) and **Launch project** for the team; the client sees "Your project
  will appear here".
- **Open to the client from the start** (it was locked for them until onboarding was complete until 29 Dec 2026): a missing Meta
  or Razorpay access doesn't stop them, or the team, ticking tasks in a later stage. While required onboarding steps are
  missing (`onboardingMissing`), the client has the checklist on top with a link to the right Onboarding step, and the team a
  note with the steps still missing and **See onboarding**. The intake ticks those tasks itself (`syncIntakeSteps`); the
  team can tick one by hand (e.g. access given on a call).
- Who is "the client" (`seesClientSide`): everyone who signs in at the client-account level, whatever their role or
  modules (owners and admins included); only the agency's team (agency-wide members) and platform staff are the team.
  The agency's own (internal) account has no client. While the account's onboarding
  lock holds the client, MCP `get_project` / `list_projects` return just the name (and onboarding steps) for them.
- Changing a project is the team's only, in three places: the database (`app.project_team_side`, migration 0915: the
  write policies on projects, phases and tasks, team notes for reading too, and `app.set_funnel_type`), the server
  actions (`assertTeamSide` in the Project overview's and the intake Responses' actions) and the MCP tools
  (`launch_project`, `create_project`, `update_project`, `delete_project`, `set_project_status`, `edit_project_board`,
  `save_project_notes`, `set_funnel_type`, `use_intake_for_cam_inputs`). The client ticks their own tasks, in any
  phase, through `app.set_client_task`.
- Views: **List** (phases and tasks, the existing board component: tick, assign, edit), **Board** (columns To do /
  In progress / Waiting on client / Done), **Timeline** (phases as bars against due dates). The Road to launch is across the
  top for everyone; the status beside the name is a menu for the team. "Where it stands", team notes, delete
  (docs/PROJECTS.md "Dashboard tabs").
- Removed: "Add a template", the client links card. The four link columns stay in the table (nothing is dropped);
  migration 0501 copies any set links into the project's team notes ("Important links") so they're still visible.
- More than one project: a switcher (newest active first).

### Onboarding lock

A managed client account can be **locked until onboarding is complete** (`sub_accounts.onboarding_lock`, migrations
1207/1208). Default **Open**; every existing account stays open; self-managed and internal accounts are never locked.

- **Choosing it.** The New client account dialog ("Client's app access": Open / Lock app until onboarding is
  complete) and the account's Edit dialog or Settings → Account (people who can edit client accounts), the team's
  **Unlock now** on the Onboarding tab, and MCP `get_onboarding_lock` / `set_onboarding_lock`. All go through
  `app.set_onboarding_lock`: locking needs `sub_accounts.edit` (or `sub_accounts.create`, for the new account dialog); opening also works for the team's people with
  `projects.edit` in the account. The client can't change it (they may update the account's name and time zone only).
- **Who is held.** The client's own logins only (`seesClientSide`: no agency-wide membership, no platform support
  visit). The agency team always sees everything, with a banner on the Onboarding tab.
- **Enforced in the database.** `app.can_uncached` (so `app.can`, `app.has_module`, every RLS policy and function
  that asks them) refuses every permission but Client onboarding's to the client's own people while the account is
  locked. `app.my_permissions` is unchanged: it lists what they'll have, so the menu can show it with a lock. The MCP
  context narrows a locked client's modules and permissions to Client onboarding.
- **Enforced in the app.** `requireSubAccount` (every page and server action of the account) sends a locked client to
  `/s/<id>/dashboard/onboarding?locked=1` from any other page of the account, with the note "Complete your onboarding
  first to continue." (the proxy's `x-asr-path` names the page; server actions post to their own page). Allowed:
  the Onboarding tab, its old `/onboarding` address, Team Chat and the Library's page (`/media`, nothing under it) only
  (`onboardingLockAllows`; Docs, Sheets and Help wait too). Addresses under `/s/<id>/` that
  aren't pages (typos, made-up links such as `/dashboard/contacts`) go through the account's catch-all page
  (`app/s/[subAccountId]/[...rest]`), so a locked client is sent to Onboarding there too; everyone else gets the 404.
  Each redirect also shows the note as a toast. The sidebar shows Onboarding first and every other item but Team Chat and the
  Library with a lock (the Dashboard not at all, no upgrade prompts); the Dashboard's tab bar shows Onboarding only. The Onboarding tab's
  banner always says the app is locked, counts the checklist as "N of M onboarding tasks done" (not the form's
  sections) and lists the agency's link and custom steps to tick, above the form. In the account switcher (top left) the
  client's own people in an account the agency manages show "Client" under its name, locked or not (not Admin or Team
  member, which read as the agency's roles); in a self-managed account they keep Admin or Team member.
- **My profile and connections.** Someone whose every account is locked (no agency-wide membership, not platform
  staff, no open account: `onboardingHoldFor`) is sent to Onboarding with the note from My profile (`/account` and all
  its sections) and from the connect addresses of their own calendar, Zoom and Google (`requireNotOnboardingHeld`), so
  there's nothing to do but onboarding. Someone who also works in an open account or an agency keeps them. In the user
  menu My profile and Help show a lock and open Onboarding; Sign out, the theme and Install app stay. The sidebar's
  "Ask for help" chat with the agency stays, so a stuck client can still ask.
- **Opening.** When the client submits the form and every required step is done (the checklist; with a project, also
  every onboarding task of the newest open project), `completeOnboarding` → `app.complete_onboarding` opens the
  account, keeps `onboarding_completed_at` and alerts the team (`team_notifications` kind `onboarding_complete`: the
  project's manager, else the agency's people who edit projects; bell, push and email like other alerts). It runs
  after the submit, after a step ticks (the client's own steps, files, logins, the gateway) and from MCP
  `submit_onboarding_form` / `set_onboarding_step`; it does nothing before that or again after. Required link and
  custom steps can only be ticked once there's a project; before that the team unlocks by hand if they need to.
- **Team Chat stays open.** The locked client keeps Team Chat (`/s/<id>/team-chat`; the menu item has no lock), so
  they can ask the agency about the worksheet. It needs no permission `app.can` would refuse: the Comm Hub's
  functions check the conversation (`app.comm_can_read_conversation`, `app.comm_can_post` via
  `app.can_access_sub_account`), and every other module stays refused.
- **The Library stays open.** The locked client keeps the Library (`/s/<id>/media`, no lock in the menu) when they can
  use it (`canUseLibrary`), so they can add logos, coach images, testimonials, case studies, screenshots, audio or any
  other file before onboarding is complete. The database already allowed it (`app.library_can` takes Client onboarding);
  nothing else opens. With no folder in the address it opens the template's **02 Client Assets** tab (`system_key`
  `client_assets`; the first tab when the agency has none or hid it), under a short hint of what to upload. "Generate
  images", New doc / New sheet, "Open in Docs" and the docs and sheets in the folders are left out while locked, since
  those pages are. Files added to Logos, Coach Images, Testimonials or Case Studies tick their onboarding steps as
  always ("Files from the Library"). Tests: `242-onboarding-lock.spec.ts`, `packages/core/test/onboarding-lock.test.ts`.
- **Team Chat coachmark.** While the account is locked for them, the menu's Team Chat item is highlighted
  (`NavItem.highlight`: a soft brand background, a ring and a dot) and `TeamChatCoachmark`
  (`components/shell/team-chat-coachmark.tsx`) points at it: a pulsing ring around the item and a brand-coloured
  callout with an arrow, "Need help with the onboarding worksheet? Click **Team Chat** anytime to message our team.".
  On phones and tablets (below `lg`) the menu is behind the top bar's menu button, so the ring goes around that
  button and the callout sits under it with an **Open Team Chat** link. Only the callout takes clicks (the frame and
  the ring are `pointer-events: none`), so the form and the menu keep working. **Got it** (or opening Team Chat) is
  remembered for that account in that browser (`localStorage` `asr:team-chat-coachmark:<account>`); the item's
  highlight stays until onboarding is complete. Once the account opens, the layout renders neither. The team never
  sees it. Tests: `303-team-chat-coachmark.spec.ts`, `packages/core/test/onboarding-team-chat.test.ts`.
- **Team Chat note on submit.** When the client's own people submit the form (the Onboarding tab, or MCP
  `submit_onboarding_form` as them), `submitOnboarding` (`packages/core/src/onboarding-submit.ts`) also posts a line in
  the account's Team Chat (default topic) **from their own account** (`app.comm_post_message`, as them), next to the
  team's alert and email, which stay as they are. "Onboarding submitted and completed." when that submit completed
  onboarding; on a first submit with checklist steps still open, "Onboarding form submitted. A few onboarding steps are
  still to do." (a later submit that completes it then says "Onboarding submitted and completed." once); without the
  lock's completion, "Onboarding form submitted."; on a self-managed account nothing (it has no chat with the agency). Edits, autosaves and later re-submits post
  nothing; the agency's team submitting for the client posts nothing. Team Chat's normal delivery sends it (no push of
  its own beyond the tick's fallback), and a refused post never fails the submit.

### Onboarding video

The agency's **onboarding explainer** plays over the app the first time a client of a locked account opens it
(`agency_delivery.onboarding_video_url`, migrations 1209/1210). No video: they go straight to the onboarding form.

- **Setting it.** Agency → Client delivery → **Onboarding video** (once client delivery is started; "Client delivery
  setup" permission; the table's RLS) and MCP `get_onboarding_video` / `set_onboarding_video`. A YouTube, Vimeo, Loom
  or Bunny link, a public Google Drive video, or a video from the agency's own (internal) account's Library ("Add from
  Library": Library videos have public addresses, so clients of any account can play them). Only addresses
  `videoEmbed` can play are taken (`onboardingVideoUrl`); empty removes it.
- **Who sees it.** Only the client's own people while the account is locked (`onboardingLocked`), never the team. They
  read the address through `app.onboarding_video(sub)` (managed client accounts, people with Client onboarding);
  `agency_delivery` itself stays the agency's.
- **The overlay.** The account's layout mounts it over the page, everything behind blurred, with the video and a
  **Continue to onboarding** button under it, which remembers the dismissal for that person and account
  (`user_preferences.prefs.onboardingVideoSeen[<account id>]`, their own row) and opens the onboarding form. The
  Onboarding tab's **Watch the welcome video again** replays it.
- **Poster image (optional).** The still a video file (Library or Google Drive) shows before it plays
  (`agency_delivery.onboarding_video_poster_url`, migrations 1216/1217): an https image, picked from the agency's own
  account's Library with "Add from Library" or pasted (`onboardingVideoPosterUrl`). YouTube, Vimeo, Loom and Bunny show
  their own thumbnail, so it's used for video files only (`onboardingVideoTakesPoster`). Clients read it through
  `app.onboarding_video_poster(sub)` (same rule as the video). MCP `set_onboarding_video` takes `poster_url` (left out:
  kept; null or empty: removed).

### Task timing and order

Each task in a funnel type's task template can carry (all optional):
- **Start day**: how many days after work starts the task starts (`startDays`, 0 to 365; the editor shows it 1-based,
  "Day 1" = 0).
- **Days it takes** (`durationDays`, 1 to 365).
- **Waits for** (`dependsOn`): the name of an earlier task in the template, whose name no other task has. The editor
  offers only earlier tasks and keeps the link when the prerequisite is renamed.

Checked twice: `funnelTemplateInput` (zod) and `app.funnel_type_check` (migration 1212) refuse a task that waits for a
later or missing task, or for a name two tasks share, and days out of range.

Launching a project copies the days into `project_tasks.start_days` / `duration_days` and links `depends_on` to the
new project's task of that name (the Client Onboarding phase never waits). The database keeps the order
(`app.project_task_order()`, a trigger on `project_tasks`): a task can only wait for another task of the same project,
never in a loop, and can't be ticked done while the task it waits for isn't ("Finish "X" first: this task waits for
it."). Unticking the prerequisite later leaves the rest alone. Deleting it frees the task that waited for it.

In the app: the board shows "Day N · M days" and a lock badge **After "X"** with the tick turned off until X is done;
the client's steps show "Opens once "X" is done". The timeline places phases with timed tasks from the day work
starts (onboarding completed, or the first non-onboarding phase) in business days.

MCP: `get_agency_funnel_type` returns `start_days`, `duration_days` and `depends_on` for every task, and
`update_agency_funnel_type` takes them (same rules); `edit_project_board`'s `setDone` returns the same refusal.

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
- Files step: the Library upload widgets for Logo, Coach images, Testimonials and Case studies.

### Files from the Library

The team often has the client's logo, photos and testimonials already and puts them straight into the Library instead
of the onboarding form. Those count the same as the form's uploads (`listIntakeUploads`, `source: "library"`):

- **Logo** (`upload_logo`): a file of category `brand`, or in the Logos folder: a folder the agency's template maps to
  `brand` (`app.library_folder_category`), or with the template key `logos` or the name "Logos".
- **Photos** (`upload_images`): category `coach_images`, or the Coach Images folder (`coach_images`, "Coach Images").
- **Testimonials** (`upload_testimonials`): category `testimonials` or `case_studies`, or the Testimonials or Case
  Studies folders.
- Folders inside those count too ("Logos/Old versions"); the nearest asset folder above a file decides. A form upload
  keeps its tagged kind; AI-generated images and the form's own file questions never count. Documents (PDF, Office)
  count and show as a file tile.

The rules live in `client-intake-form.ts` (`intakeAssetFolders`, `intakeUploadKindOf`), so no migration was needed.
Where they're used:

- **Your files** on the Onboarding tab shows them ("In your Library", no remove button: they're removed in the
  Library), and its x/3 badge and ticks count them. The team's Responses view lists them too.
- **Steps and the Project overview**: `getClientWorkspace` (every Dashboard tab read) ticks a file step (logo, photos,
  testimonials) the Library covers whose task isn't done yet (`pendingIntakeSteps`, `tickClientSteps`), so accounts whose files were in the
  Library before (or before the project) open on the next visit without a re-upload. `loadClientWorkspace` then runs
  `completeOnboarding` when that finished onboarding, which opens a locked account. Nothing is written when everything
  already matches.
- **Right away**: the Library's uploads (images, videos, documents), moves, category changes and folder moves, and the
  MCP tools `upload_media`, `upload_library_file` and `move_library_files` call `syncOnboardingFiles` (one small read
  while no file step is waiting; it never fails the Library change). The MCP tools return `onboardingStepsTicked`.
- An archived file leaves "Your files" at once. Like every intake step, a ticked step stays ticked when its last file
  goes. While a matching file is in the Library, a file step the team unticks is ticked again on the next read.

## 4. Library (one drive per client account)

"Library" is the only name in the UI: the sidebar item, the page title, the client's view, MCP
tools and these docs. It replaces both the old "Media library" page and the "Space" tab; `/dashboard/space` and any
other Space address redirect to it. `/s/<id>/media` is its one address (pickers link there). It
used to have a second copy as a Dashboard tab (`/s/<id>/dashboard/library`); that address now redirects to `/media`,
keeping the folder or search, so there's one Library and no Dashboard tab for it.

### Layout

Google Drive style. **Top tabs** are the top-level folders. Clicking a tab shows its inner folders as a **tree in a
left sidebar** (any depth). On the right: the current folder's sub-folders, files and docs, with a **grid / list
toggle**, breadcrumbs, multi-file drag-and-drop upload, "New folder", "New file" (Document or Sheet: the native doc
or sheet, made in the folder, or an imported one; docs/SHEETS.md "In the Library"), a search box across every folder, and per item: preview (docs and sheets open in their
editor), download, rename, move, delete (archive; an Archived view brings things back, binned docs and sheets
included). The Dashboard frame and the full page render the same `LibraryBrowser` component.

### Fixed structure (managed accounts)

Comes from the agency's **Library folder template** (Client delivery, §9), applied when a managed account is created.
Nothing is hard-coded: the built-in starter "Coaching funnels agency" (ASR Media Pro's Google Drive "Master Folder")
is what existing agencies get, so their behaviour doesn't change:

| Tab | Inner folders |
|---|---|
| 01 Ads | Image Ads, Video Ads, Ad Copy |
| 02 Client Assets | Logos, Coach Images, Testimonials, Case Studies |
| 03 Funnel | one folder per funnel (made when the funnel is made) |
| 04 Community Assets | LMS Banners, Product Boxes |
| 05 Strategy and Copy | |
| 06 Low Ticket Course | Modules, Bonuses |
| 07 High Ticket Sales Training | |
| 08 Nurture | |
| 09 Onboarding | (plus a read-only "Onboarding responses" item: the intake answers page, not a stored file) |

Fixed folders carry a `system_key` from the template (`ads`, `ads/image_ads`, ...). The template has two levels
(tabs and their inner folders); deeper folders are made per account. They can't be deleted or moved. Only agency people
(agency members, or platform staff on a support grant) can rename or hide them; a hidden folder is still there and its
files keep their place, it just doesn't show as a tab for the client. Everyone else sees them as fixed.

### Custom folders

Anyone with Library access can add top-level tabs and sub-folders at any depth, rename them, move them and delete
them (delete only when empty, so nothing is lost by accident). Sibling names are unique (case-insensitive), so a
path like `05 Strategy and Copy/Landing page copy` always means one folder (MCP addresses folders this way).

### Who has Library access

`app.library_can(sub)`: everyone the media library opened before (`app.media_can`: Project Studio, Pages & websites,
Conversations, Automations, Social, Meta Ads), people with the Media permission (`media.view`: account owners and
admins, agency owner / admin / manager / staff), and the client's people with Client onboarding. Inside it, everyone
can view, upload, make docs and manage folders; fixed folders keep the rules above. RLS on `media_folders`,
`media_assets` and `library_docs` uses the same function. This replaces the narrow onboarding-only policies of 0284.

### Files

With Cloudflare R2 on (docs/R2.md), every file can be up to 20 GB and almost any type is taken; see "File types" and
"Uploading" there, which also cover the onboarding form's uploads. The rules below are those without R2.

- Images (PNG, JPEG, WebP, GIF, 15 MB) and videos (MP4, MOV, 50 MB) stay in the public `media` bucket, because pages,
  emails and posts link them.
- Documents go to a new **private** `library` bucket (50 MB): PDF, DOCX, PPTX, PPT, XLSX. They're read through
  short-lived signed links made with the person's session (Storage RLS: `app.library_can`). Macro-enabled types
  (DOCM, PPTM, XLSM) are refused. After the browser uploads one, the server reads its first bytes as the person and
  checks them (PDF `%PDF-`; DOCX / PPTX / XLSX: a ZIP holding `[Content_Types].xml` with the right main part and no
  `vbaProject.bin`; PPT: the OLE header). A file that fails the check is removed again.
- `media_assets.folder_id` places a file in a folder (null = Unfiled). `media_assets.folder` stays as the file's
  category, because the generators, pickers and MCP use it. Storage paths never change when files move.

### Short links

An image's or video's ⋮ menu → **Copy link** copies a short link, `<address>/f/<code>` (for sending on WhatsApp). They're
public files already; the short link only sends the visitor on (302) to the file's public address. `<address>` is the
client's own working domain when it has one, else the address the person is using.

- The code is 8 random characters (`0-9a-z` without `i l o u`). One per file in `media_short_links` (unique `code`, unique
  `media_asset_id`): made the first time someone copies the file's link, as them (`shortLinkAction`, `libraryShortCode` in
  `packages/core/src/library-short-links.ts`; row-level security lets people who see the account's Library files add a code
  in their own name, for a live file in its own account), and the same every time after that.
- Documents have no Copy link: they're private, with a public link that's turned on and off (below).

### Public links

PDFs and every other document in the Library are private (`library` bucket): people with access open them through a
10-minute signed link. A document's ⋮ menu → **Public link** turns on a link anyone can open without signing in,
`<address>/files/<token>`, one file at a time, with **Copy link**. Files with it on show **Public** in the Library.

- **The token** is 32 hex characters, 122 random bits from `gen_random_uuid()` (`media_short_links.token`, migration 1515),
  made with the file's row the first time and never changed. `enabled` is the switch. People who may add files to the
  account's Library (`app.library_can`) flip it, as themselves (`setFilePublicLink` in
  `packages/core/src/library-public-links.ts`, policy `media_short_links_update`); nothing else about the row can change.
  Off and on again gives the same link.
- **Opening it:** `proxy.ts` rewrites `/files/<token>` (and `/f/<code>`) to `/api/file-links/<key>` on every address. The
  route asks `app.library_public_file(key)` (SECURITY DEFINER, granted to `anon`) on every visit; it gives a file only while
  its link is on and the file, client account and agency are live. PDFs and recordings up to 25 MB come through the app
  (`Content-Disposition: inline`, `Range` passed on for viewers and players). Types a browser shouldn't open in place (HTML,
  SVG, code, Office files, archives) only download, from storage's own address through a fresh 10-minute signed link, and
  so do files over 25 MB (a PDF still opens). The signed links are made with `SUPABASE_SECRET_KEY` or R2's keys.
- **Turning it off** (or deleting the file) stops the link at once: every answer is `private, no-store`, so there's no copy
  left to serve; the visitor sees "This file is no longer available" with a 404. Someone who was sent on to storage a
  moment before (a download or a big file) can finish with that signed link for up to 10 minutes.
- **Replace with a new version** (⋮ menu, documents only): the new file is uploaded as usual, then
  `app.library_replace_file(file, new file)` swaps the two rows' contents. The file keeps its id, folder, name (unless the
  type changed) and public link, so links already sent open the new version; the older version is under **Archived**. Lessons
  that offer the file give the new version too.
- **Search engines:** every answer has `X-Robots-Tag: noindex, nofollow, noarchive`, and `/files/` is disallowed in
  robots.txt on clients' domains (added to their own text too: `robotsTxt`) and on the app's addresses
  (`apps/web/src/app/robots.txt/route.ts`).
- **Picking a file for a link:** **Library file** (`components/library-link-picker.tsx`) beside the text box or link field in
  emails (broadcasts, templates, automations), WhatsApp and DM steps, team notifications, replies in Conversations and on a
  contact, snippets, WhatsApp templates, and the page editors' buttons, links and HTML. It puts the file's link in; picking a
  private document turns its public link on (the picker says so, and a message says it was turned on). Images and videos go
  in as their short link.
- **Codes copied for documents before 1515** (`/f/<code>`) keep working, as a public link that's on: the switch turns the old
  and the new address off together.
- No tracking: nothing is counted or stored about visits.
- MCP: `get_library_file_public_link`, `set_library_file_public_link`, `replace_library_file`.

### Right-click menu

Like Google Drive, a right-click in the file area opens the Library's own menu instead of the browser's:

- On empty space: **New folder** (inside a folder), **Upload files** (in a folder or Unfiled) and, for people who can
  edit docs, **New doc** and **New sheet**. They're the same actions as the New folder, Upload and New file buttons and
  make the item in the folder that's open. In Archived and in search results, empty space keeps the browser's menu.
- On a file, doc, sheet or folder card: that item's own ⋮ menu (Preview, Open in Docs for Word files, Download, Copy
  link, Rename, Move, Delete, or what the item has), opened at the pointer. A fixed folder that has no menu for the person keeps the browser's menu.
- `useContextMenu` and `ContextMenu` in `apps/web/src/components/ui/overlay.tsx`: the same Radix menu items as the ⋮
  menus, opened at a point. It flips and shifts to stay in the window, works with the arrow keys and Enter, and Escape
  or a click outside closes it; focus goes back where it was. The Menu key or Shift+F10 opens it at the focused item.
  Text fields (inputs, text areas, editable text) keep the browser's menu, also inside an item's dialogs. Colours are
  the theme's tokens, so it follows light and dark.

### Word files

A Word file (.docx: its type, or its name when the browser gave a generic type) previews formatted in the Library's
preview: headings, bold and italic, lists, tables, links (they open in a new tab) and images, on a page like a doc's.
The file is converted on the server (`previewDocxAction` in `apps/web/src/app/library-docx-actions.ts`): only after the
person's own read of its row passed RLS (`getLibraryFile`), its bytes are read like a download (with their Supabase
session, or R2's keys on the server; `readFile` in `lib/library-storage.ts`), converted with Docs' importer
(`convertDocx`, images kept inside the HTML, nothing stored) and sanitized (`sanitizeDocHtml`) before the browser shows
it. mammoth and the other converters load inside the action only, never with the Library page (docs/ARCHITECTURE.md
"Heavy modules stay out of the shell"). Files over 10 MB (Docs' import limit), damaged files and very long ones say why
they can't be shown, with Download below. Old Word files (.doc) are download-only, with a hint to save them as .docx.

**Open in Docs** (beside Download in the preview, and in the file's ⋮ and right-click menus, for Word files only and
only for people who can edit docs; not on archived files) makes an editable doc of the file in the same folder, the
same way Docs' Import does (`importWordFile` in `lib/docs-import.ts`: formatting, tables, images in `doc-images`,
comments, and the Word file kept for download in the `docs` bucket, all as the person), then opens it. The Library
file stays as it was. It needs Docs (`docs.edit`) and the Library; the database checks the folder again.

### Auto-filing

Each template folder can list the file categories it collects (`files`), and one tab can be the funnels' home
(`funnels`: a folder per funnel inside it). A trigger files new library rows that have no folder into the account's
folder for their category. In the starter: `brand` → Client Assets/Logos, `coach_images` → Coach Images,
`testimonials` → Testimonials, `case_studies` → Case Studies, `product_boxes` → Community Assets/Product Boxes,
`lms_banners` → LMS Banners, `image_ads` → Ads/Image Ads, `emails` → Nurture; anything else with a funnel → 03
Funnel/<funnel>. The intake's photos now use the new `coach_images` category (so they land in Coach Images), the logo
`brand` (Logos). The migration files all existing assets the same way (earlier intake photos move from `brand` to
`coach_images`). Anything that maps nowhere shows under an **Unfiled** tab, which appears only while it has files.
Nothing is lost: every existing file stays and is listed.

### Add from Library (media fields)

Every field that takes an image or video address keeps its link box (YouTube, Vimeo, Drive, an image link…) and gets
an **Add from Library** button beside it. It is one shared component, `apps/web/src/components/library-picker.tsx`:

- `LibraryPicker({ kind, onPick })`: the button and dialog. `kind` is `"image"`, `"video"` or `"media"` (either).
  `onPick` gets `{ id, url, name, mime, width, height }`. The client account comes from the address (`/s/<id>/…`), or
  pass `subAccountId`. Agency-level pages (no client account) have no Library, so the button hides itself there.
- `MediaUrlInput({ kind, name, defaultValue, … })`: the link box plus the button, for plain form fields (`name` +
  `defaultValue`). Picking fills the box as if typed (`fillInput`), so onChange and "unsaved changes" see it.
- `MediaPicker({ onPick, kind })` (`components/media-picker.tsx`) is the same picker, handing back only the address
  (the older image fields use it).

The dialog searches by name across every folder, or browses one folder (the folder tree; "Unfiled"), newest first,
60 at a time. It reads with `pickLibraryMediaAction` → `pickLibraryMedia` (`packages/core/src/library.ts`) as the
signed-in person, so Library RLS (`app.library_can`) decides what they see, and only after `canUseLibrary` (the
media module or Library access). It lists **only live files in the public `media` bucket** whose type matches:
images and videos have a public address (Supabase Storage's public bucket, or R2's public bucket once R2 is on), so a
picked file shows and plays on published pages and in the member portal. Private documents (`library` bucket,
signed links only) are never offered. Videos play in the app's own player: `videoEmbed` treats `.mp4`, `.m4v`,
`.mov`, `.webm` and `.m3u8` addresses as video files.

To use it on a new field, put `<LibraryPicker kind="image" onPick={(f) => set("thumbnailUrl", f.url)} />` beside the
controlled input, or swap a plain `<Field name="…">` for `<MediaUrlInput kind="image" name="…" />`. The stored value
is just the address, so nothing else changes.

## 5. Native docs (session S4)

Native docs, the editor and DOCX / Google Doc import are built by the S4 session (08xx migrations). The Library
shows them in folders once they exist; until then DOCX files are stored and downloadable. The outline below is the
agreed shape for the hand-off.

- New tenant table `library_docs`: `folder_id`, `title`, `html` (sanitised on the server with sanitize-html: headings,
  paragraphs, bold / italic / underline / strike, lists, quotes, code, tables, links, images from our own media
  bucket, horizontal rules), `source` (`editor`, `docx`, `google`, `mcp`, `drive`), `source_asset_id` (the original
  DOCX, kept for download), `drive_file_id` (re-import de-dupe), `created_by`, `updated_by` (set by a trigger),
  `deleted_at`. RLS with `app.library_can`, audit and updated_at triggers.
- Docs show up in folders next to files. The editor is TipTap: clean, minimalist typography (a narrow reading column,
  serif-free, generous line height), title field, toolbar, autosave (debounced), "Last edited by <name>, <time>".
  Rich paste keeps headings, bold, lists, tables and links (TipTap's paste plus the same sanitiser on save).
- The Dashboard "Docs" tab lists the account's docs (all folders, newest first, search) and opens the same editor.
  The earlier studio-based Docs tab draft is dropped.
- **DOCX in**: uploading a DOCX keeps the original file and makes a native doc from it (mammoth → HTML → sanitiser),
  linked by `source_asset_id`. **Export**: DOCX (html-to-docx, on the server) and PDF (a print view; the browser's
  "Save as PDF").
- **Google Docs in**: by link (a Doc shared "Anyone with the link" is exported as DOCX from Google and converted), or
  by picking it in Google's Picker (drive.file; the browser exports it with the person's short-lived token).

## 6. Account types

- `sub_accounts.management`: `managed` (Managed by agency, the default, so every existing account, including Yash Get
  Paid Clients, is managed) or `self` (Self-managed by client). Chosen when the account is created; the agency
  (people who can create client accounts) can change it later in the account's settings.
- Managed: funnel type, onboarding wizard, project tracker and its lock, and the fixed Library structure.
- Self-managed: no Onboarding / Project overview tabs or menu items and no fixed structure: just the Library with their
  own folders and docs, and a Dashboard without those tabs. Switching to self-managed turns the fixed folders into
  ordinary folders (nothing is deleted); switching back re-adds the fixed structure (adopting same-named folders).
  No Team Chat with the agency either (migration 1525; docs/COMM-HUB.md "Self-managed accounts"): they have My team for
  themselves and support tickets for the agency, and they aren't in the agency's Client Hub.
- MCP: `create_client_account` and `update_client_account` take `management`; `get_workspace` returns it.

Built (PR 5, migrations 0504, 0505):
- The column has a check and isn't in the columns people may update directly; it changes only through
  `app.set_sub_account_management(sub, management)`, which needs `sub_accounts.edit` at the agency (`sub_accounts.create` until migration 1432)
  (`app.can_agency_on`, so the platform owner on an owner visit too) and is audited like any account update.
- The type is set when the row is inserted, so a self-managed account never gets the fixed folders: the New client
  account form (`app.onboard_client`) passes it in the transaction setting `app.new_account_management`, which a
  `BEFORE INSERT` trigger copies; `createSubAccount` (and MCP) insert it directly.
- `app.library_apply_template` and "Apply to existing accounts" skip self-managed accounts.
- In the app: a "Who manages it" choice on the New client account form, the account card's Edit dialog and the
  account's Settings; a "Self-managed" badge on the agency's account cards. Self-managed accounts get no funnel type
  and open on their Dashboard; the Onboarding and Project overview tabs (and their pages) aren't there, and the
  Library doesn't show onboarding answers.

## 7. Import from Google Drive

**Built another way: see docs/DRIVE-IMPORT.md** (an internal app with `drive.readonly` for ASR's own accounts, and a worker
that copies whole folders). The plan below is kept for its research only.

Scopes: no restricted scope. `drive.readonly` would need Google's yearly CASA assessment, so the import uses only
the Picker with `drive.file` (non-sensitive) and public share links.

- Research result: picking a **folder** in the Picker with `drive.file` grants access to that folder only, not its
  contents (listing its children comes back empty). So the import offers two ways:
  1. **Pick files** (Picker, `drive.file`, multi-select with folder navigation, Shift-click / select-all in a folder).
     Picked files import into the current Library folder. Picked folders are tried too: if Google returns their
     contents they're imported with their tree, otherwise they're flagged with a hint to open the folder and select
     its files, or use 2. The person's token never leaves the browser; the browser runs the import.
  2. **Paste a folder link** shared "Anyone with the link can view": the server lists it recursively with an API key
     (no sign-in, no scopes), keeping the sub-folder tree, and imports in the background (the jobs tick), resumable.
     The MCP tool `import_drive_folder` uses this route.
- Both create a `library_imports` job with `library_import_items` (one per Drive file: status pending / done /
  skipped / failed, the reason), so the panel shows progress, a re-run resumes, and items already imported (same
  `drive_file_id` in the account) are skipped.
- Conversions: Google Docs → DOCX export → native doc; DOCX → native doc (original kept); Sheets → XLSX; Slides →
  PPTX (Google's export limit is 10 MB; bigger ones are flagged); images, videos, PDFs as files. Unsupported types
  and files over the limits (images 15 MB, videos and documents 50 MB) are skipped and listed with the reason.
- Background writes have no user session, so the jobs tick uses `SUPABASE_SECRET_KEY` for Storage and
  SECURITY DEFINER functions (`withService`) for rows, both scoped to the job's account and target folder.
- Google Cloud console (existing OAuth client): enable the Google Picker API and Google Drive API; keep the Picker API
  key (HTTP referrer restricted to the app's domains, API restriction Picker + Drive); add the `drive.file` scope on
  the OAuth consent screen; set `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`, `NEXT_PUBLIC_GOOGLE_PICKER_CLIENT_ID`,
  `NEXT_PUBLIC_GOOGLE_PICKER_APP_ID` (the project number). For links, a second key `GOOGLE_DRIVE_API_KEY` with no
  referrer restriction, API restriction Drive API only.

## 8. MCP tools (by path)

Paths are `/`-joined folder names from the top tab, e.g. `05 Strategy and Copy/Landing page copy`.

- `list_library` (folders as a tree, or one folder's folders, files and docs), `create_library_folder` (makes missing
  parents too), `create_library_doc` (Markdown or HTML), `get_library_doc`, `update_library_doc`,
  `upload_library_file` (DOCX is converted to a doc and kept; PDF / PPTX / XLSX / images / videos stored; public
  https link or base64), `move_library_item`, and `upload_media` gains `folder_path`.
- Same checks as the app: the access key's person must pass `app.library_can`; rows are written as them (RLS); files
  go through the same byte checks; storage uses the secret key only after the check, as `upload_media` does.

## 9. Client delivery (per agency)

Everything "managed by agency" is the agency's own process, so it's configured per agency under **Agency settings →
Client delivery** (people with the new `client_delivery.manage` permission: agency owner and admin). Self-managed
accounts ignore all of it.

| Part | What the agency sets | Used by |
|---|---|---|
| Library folders | top tabs and inner folders, order, which file categories each collects, the funnels tab; "Apply to existing accounts" adds missing folders (never removes or renames) | new managed accounts, auto-filing |
| Funnel types | its own list (create, rename, archive, reorder) | account creation, Launch project |
| Task templates | per funnel type: phases, tasks, order, start offset and duration (days), default assignee role, depends on (another task of the template) | the project's tasks and timeline |
| Onboarding steps | checklist: form / upload to a Library folder / Meta access / payment keys / DNS / link / custom; required or optional | the Onboarding tab; required steps complete onboarding |
| Intake form | sections, fields (text, long text, select, multi-select, upload, repeatable rows), placeholders / examples, help, required | the Onboarding wizard |
| Meta access (in Agency settings → Client onboarding) | its own Business Manager ID, optional instructions and video link | the client's Meta step and partner guide |

- Storage: `agency_delivery` (one row per agency: `library_folders`, `onboarding_steps`, `intake_form` as validated
  JSON, Meta fields) and `agency_funnel_types` (one row per type, with its task template). Agency members read them;
  clients read only what their screens need through SECURITY DEFINER functions; `client_delivery.manage` writes.
- Templates: the built-in starter **"Coaching funnels agency"** is today's ASR Media Pro setup (funnel types, task
  lists, onboarding steps, intake wizard, folders, BM ID). A new agency picks "Copy the starter" or "Start blank".
  Every existing agency is migrated to the starter's values, so nothing changes for ASR Media Pro.
- MCP: read and update funnel types, task templates, the intake form, the folder template and the BM ID.
- Funnel type keys (agreed with S1, PR #442): types an agency creates get `agency_<slug>` keys (`isAgencyFunnelKey`
  from `@asr/core/funnel-settings`) and name a funnel-builder type (`builderType`, one of `FUNNEL_KINDS`) for "Create
  funnel". Types copied from the starter keep the built-in keys, because existing projects and accounts hold them. Built-in
  keys (`RESERVED_FUNNEL_KEYS`) can't be used for new types, and renaming a type only changes its label.

Built (PR 6, migrations 0506, 0507): funnel types and task templates.
- `agency_funnel_types` (agency-level, no client account): `key`, `name`, `project_name`, `builder_type`, `template`
  (phases in order; each with a name, optional `dueAfter` (`onboarding` or `approval`) and `dueDays` (0 to 365), and
  tasks with a name, `owner` (`team` or `client`), `isApproval` and an optional `taskKey`), `position`, `archived_at`.
  Agency members read; inserts and updates need `client_delivery.manage`; there are no deletes (archive instead), and
  the key and agency never change. A trigger checks names, keys (new ones are built-in or `agency_<slug>`), the builder
  type and every phase and task (30 phases, 100 tasks each, at most 50 types per agency; onboarding tasks can't be added,
  because every project gets the shared Client Onboarding phase first). Audited.
- No rows means the built-in list (`BUILTIN_FUNNEL_TYPES` in `@asr/core/project-templates`), so existing agencies see no
  change. The first change (add, edit, archive, reorder) copies the built-in list into the agency's rows.
- Built-in types added later (Lead generation and Start from scratch, migration 0636) reach agencies on the built-in list
  at once. An agency with its own copy sees "Add Lead generation" / "Add Start from scratch" under its list
  (`addBuiltinFunnelType`, MCP `add_builtin_agency_funnel_type`; `list_agency_funnel_types` returns `missingBuiltin`),
  which adds the type at the end with its built-in key and template, or brings back an archived copy.
- `app.set_funnel_type` accepts only the agency's live types (`app.funnel_type_ok`); an account keeps its current type
  if the agency later archives it. `app.funnel_type_name(sub)` gives the client's screens the type's name. The
  `funnel_type` checks on `sub_accounts` and `projects` are now a key pattern instead of a fixed list.
- Launch project and "change funnel type (and rebuild)" use the agency's type: the project gets its project name, the
  Client Onboarding phase, then the template's phases and tasks.
- In the app: a "Funnel types" card in Client delivery (reorder, archive / restore, "New funnel type" from scratch or a
  copy of another type) and an editor per type (name, project name, funnel builder type, phases and tasks). Every
  funnel type picker (new client account, Project overview, the agency's account cards and projects) lists the agency's
  live types.
- MCP: `list_agency_funnel_types`, `get_agency_funnel_type`, `create_agency_funnel_type`, `update_agency_funnel_type`,
  `archive_agency_funnel_type`, `reorder_agency_funnel_types`, `add_builtin_agency_funnel_type`; `create_client_account`, `set_funnel_type` and
  `launch_project` take any of the agency's keys.
- Per-task start day, length and "waits for" are built (W4, migrations 1211, 1212): see "Task timing and order" under
  §2. Not yet: a default assignee role per task.

Built (PR 7, migrations 0508, 0509): onboarding steps and Meta access.
- `agency_delivery.onboarding_steps` (null = the built-in seven steps, `BUILTIN_ONBOARDING_STEPS` in
  `@asr/core/onboarding-steps`): an ordered list of steps, each with a `kind`, `name`, `required` and optional `help`.
  The kinds the onboarding form covers (`form`, `logo`, `photos`, `testimonials`, `meta`, `payment`, `domain`) keep their
  fixed task keys, so the form still ticks them, and each can be listed once; `link` (with an https `url`) and `custom`
  steps get `step_<slug>` keys and the client ticks them. Up to 30. `app.onboarding_steps_check` checks every step;
  only `client_delivery.manage` updates the column; audited with the row.
- Clients read their account's list through `app.account_onboarding_steps(sub)` (agency members, account members,
  platform staff with the account's support grant).
- A launched project's Client Onboarding phase is built from the list: required steps are onboarding tasks (onboarding is
  complete once they are done), optional ones ordinary client tasks. No steps: no onboarding phase. Projects already running keep their tasks.
- The client's checklist (Dashboard tab badge, project card, the Project overview) follows the list; link and
  custom steps are ticked with "Mark done" on the Project overview (with their help line and link).
- Meta access: the Business ID was already per agency (Agency settings → Client onboarding); that card now also takes
  optional Meta instructions and a how-to video, shown on the client's Meta step and its guide.
- In the app: an "Onboarding steps" card in Client delivery (once it's set up): rename, reorder, required or optional,
  remove, add a form-covered step back or a link or custom step, "Use the built-in steps".
- MCP: `get_onboarding_steps`, `update_onboarding_steps` (the whole list, or `reset`); `update_agency_settings` and
  `get_agency_settings` gain `meta_instructions` / `meta_video_url`.
- Removing a step removes its part of the onboarding form (PR 8): the domain, payment and Meta sections and each upload
  show only while their step is in the list.

Built (PR 8, migrations 0510, 0511): the onboarding form (intake form builder).
- `agency_delivery.intake_form` (null = the built-in form, `INTAKE_SECTIONS` in `@asr/core/client-intake-form`): an
  ordered list of sections, each with a `title`, optional `description` and its questions (`key`, `label`, `kind`,
  `counted` (required), optional `help` and `placeholder` (the example), `options` for choices, `columns` / `maxRows`
  for tables). Up to 30 sections of 60 questions.
- Built-in sections and questions keep their keys, and what they do always comes from the code (`resolveIntakeForm`
  in `@asr/core/intake-form-builder`): logins stay sealed, the payment section still connects Razorpay, the access
  sections and the form still tick their steps, conditions (Section E, the registrar login) and the pillar examples stay.
  The agency changes their wording, help, example and whether they're required, reorders or removes them. The questions
  the logic needs (`LOCKED_INTAKE_FIELDS`: the domain's and payment's choices and logins, Meta's partner tick, "Do you
  already sell a paid programme?") stay while their section is in the form.
- The agency's own sections get `sec_<slug>` keys and questions `f_<slug>` keys, of kind short or long answer, email,
  phone, link, one choice, several choices (`multiselect`, new), tick box or rows (a table). Keys never change, so
  answers stay attached; answers to removed questions stay saved (not shown), and come back with the question.
- `app.intake_form_check` checks every section and question (keys, kinds, lengths, choices, columns; logins only in the
  built-in domain and payment sections); only `client_delivery.manage` updates the column; audited with the row.
  Clients read their account's form through `app.account_intake_form(sub)` (as `account_onboarding_steps`).
- The account's form (`accountIntakeForm`): the agency's form without the access sections and uploads whose step was
  removed. Completion, "Fill in the form" (every section that isn't domain, payment or Meta), the steps the form ticks,
  answer checks ("<question>: <problem>") and the team's Responses view all use it.
- In the app: an "Onboarding form" card in Client delivery (once it's set up): sections (rename, describe, reorder,
  remove, put a built-in one back, add your own) and their questions (label, answer type for your own, required, help,
  example, choices one per line, table columns and rows, reorder, remove, put a built-in one back), "Use the built-in form".
- MCP: `get_intake_form`, `update_intake_form` (the whole form, or `reset`); `get_client_intake` shows the account's form.
- File-upload questions and conditions on the agency's own questions are built (W4, migration 1213): see "Onboarding
  form: file questions and conditions" below. Not yet: editing the built-in questions' choices.

### Onboarding form: file questions and conditions

- **File upload** is a kind of the agency's own questions: `accept` (`images`, `media` = images and MP4 / MOV videos,
  `documents` = PDF, Word (DOCX), PowerPoint (PPTX, PPT), Excel (XLSX), or `any`) and `maxFiles` (1 to 20, default 5).
  The client uploads in the question itself. Images go through the server (read as images, up to 10 MB); videos and
  documents go straight from the browser on a one-time upload address, then the server checks the type and size
  (documents by their bytes: no macros) before the Library row is added as the person (RLS), and removes the file again if
  that's refused (`app/s/[subAccountId]/onboarding/question-file-actions.ts`, the same rules as the Files step and the
  Library's documents). Images and videos land in the public media bucket (`<account>/other/`), documents in the private
  library bucket (`<account>/docs/`); documents open on a 10-minute signed link.
- The files are Library items tagged `onboarding`, `question` and `q:<section>.<question>` (`listIntakeQuestionFiles`),
  never part of the saved answers. Completion, the steps the form ticks and the team's view count a file question by its
  files (`withQuestionFiles`), so a required one is answered once it has a file; adding or removing one counts the form
  again. The team sees the file names with the answers and the files under Files ("From the form's questions").
- **Conditions** (`showIf`): any of the agency's own questions can be shown only when a choice, several-choices or tick-box
  question above it in the same section has one of the chosen answers (several choices: any of them; tick box: ticked
  or not ticked). Built-in choice questions above work too. Hidden questions don't count, and a question that depends on
  a hidden one is hidden too. The editor's "Show always / only when …" row under each of the agency's questions sets it;
  saving refuses a condition on a question below, a text question, or an answer the question doesn't have.
- The database checks the same (`app.intake_form_check`, migration 1213): file questions only with `f_` keys and a valid
  `accept` and `maxFiles`, conditions only on `f_` questions and only on a question above.
- MCP: `get_intake_form` / `update_intake_form` read and take `accept`, `maxFiles` and `showIf` (by key or label, answers
  by value or label, `true` / `false` for a tick box); `get_onboarding_form` lists the file questions with what they take
  and the files in `questionFiles`; `attach_onboarding_file` puts a file already uploaded to the Library (`upload_media`,
  `upload_library_file`) on a question; `remove_onboarding_file` takes it off.

### Intake submitted alert

When a client account's onboarding form becomes submitted (the first time; correcting an answer or submitting again later
doesn't repeat it), the agency is told (migrations 1214, 1215):

- **The bell** (`team_notifications`, kind `intake_submitted`, "<Account> submitted their onboarding form", linking to
  `/s/<account>/dashboard/onboarding?view=responses`): the people on the account, i.e. agency staff assigned to it and the
  newest open project's manager, else the agency's owners and admins. An unread one isn't repeated. Rung by the trigger
  `app.intake_submitted_alert` on `client_intake`, so the app, the MCP connector and any other way of submitting all
  alert. These bell rows aren't emailed one by one; push notifications to devices still go out (docs/PUSH.md).
- **An email** to the agency's own address (its support email under Help → Client support, else its owners' sign-in
  emails) and to its **Alert emails**: the trigger marks the form `alert_due`, and the every-minute tick
  (`runIntakeAlerts`, `app.intake_alert_emails_claim` as `app_service`) emails each address once from the platform's
  sender with the agency's name, linking to the responses on the agency's own app domain once it's live.
- **Alert emails** (Agency settings → Alert emails, `agency_alert_settings`): up to 10 extra addresses; agency members
  read them, owners add and remove them. The app and the database both trim, lower-case, drop repeats and refuse
  anything that isn't an address (`cleanAlertEmails`, trigger `app.agency_alert_settings_clean`). Meant for every alert
  the agency gets by email; the intake alert is the first.
- MCP: `get_agency_alert_emails`, `set_agency_alert_emails` (replace the list, or `add` / `remove`); the bell shows in
  `list_my_alerts`.
- The onboarding-complete alert (intake submitted and every required step done; "Onboarding lock") stays as it was.

#### Dismissing alerts

× on a banner (`TeamAlerts`) marks it read for good (`team_notifications.read_at`, the person's own row, RLS). It's sent
to `POST /api/alerts/<account>/read` with `keepalive`, not as a server action: Next runs a page's server actions one at a
time, so a dismissal used to wait in the browser behind a slow one, and a reload dropped it. Until the server confirms it,
the tab remembers it (`lib/team-alerts-store.ts`) and sends it again after a reload. A page that was already being made when
the server confirmed it still lists the alert, so the tab also keeps when each one was confirmed and hides it (and sends it
again) on a page asked for before that. One that fails brings the banner back with a message.

The person's `intake_submitted` and `onboarding_complete` alerts are also marked read when they click "See their responses"
and when they open the answers: Dashboard → Onboarding (either view) or the Library's responses folder
(`OnboardingAlertsSeen`). Only once the page is really open (hovering a link fetches it ahead), only their own, and not
while someone is logged in as them.

## Data kept

- Intake answers, logins, uploads, projects, phases, tasks, notes and update reads are untouched (only renamed
  funnel types and the moved onboarding photos).
- The watch-video steps on existing projects stay as tasks but stop gating onboarding (`is_onboarding = false`).
- Project link columns stay; their values are copied into team notes.

## PRs

This is session S3 (migrations 05xx). Every PR ships its MCP tools too (create, read, update, delete and every action
a person can take), tested, and is smoke-tested on prod after merge.

1. Plan + funnel types, no auto project, Launch project, Ready to launch. Migrations 0500, 0501.
2. Dashboard tabs, sidebar, redirects, Project overview (locked, list / board / timeline).
3. Intake wizard.
4. Library + Client delivery foundation: `agency_delivery` with the Library folder template (starter for existing
   agencies), Client delivery settings page (Library folders section), folders tree, fixed / custom folders, private
   documents bucket, auto-filing, MCP Library tools by path and the folder template tools. Replaces the flat Space
   (#428). Migrations 0502, 0503.
5. Account types (managed / self-managed), chosen at creation, MCP.
6. Funnel types and task templates per agency (replaces the built-in list and project templates), MCP.
7. Onboarding steps and Meta access per agency, MCP.
8. Intake form builder (the current wizard becomes the starter's form), MCP.
9. Import from Google Drive, MCP `import_drive_folder`. (Google Docs become native docs once S4's docs land; until
   then they're imported as DOCX files.)

Native docs (editor, DOCX / Google Doc conversion, DOCX / PDF export, Docs tab) belong to session S4.

## Status

| PR | What | Migrations | State |
|---|---|---|---|
| 1 | Funnel types, Launch project | 0500, 0501 | merged (#417) |
| 2 | Dashboard tabs, Project overview, redirects | none | merged (#419) |
| 3 | Onboarding wizard | none | merged (#425) |
| 4 | Library + Client delivery foundation | 0502, 0503 | merged (#428) |
| 5 | Account types | 0504, 0505 | merged (#502) |
| 6 | Funnel types and task templates per agency | 0506, 0507 | merged (#504) |
| 7 | Onboarding steps and Meta access per agency | 0508, 0509 | merged (#510) |
| 8 | Intake form builder | 0510, 0511 | in review |
| 9 | Import from Google Drive | docs/DRIVE-IMPORT.md | built |
