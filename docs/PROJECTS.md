# Projects and client onboarding

Projects (one template per funnel type, phases, team and client tasks) are described in docs/ROADMAP.md
("Very end"). This page covers the newer pieces.

## Onboarding intake

The client's onboarding questions live in the app (replacing the Google Drive worksheet).

| Table | What it holds | Who can read | Who can write |
|---|---|---|---|
| `client_intake` | One row per client account: `answers` (JSON, one object per section), `status` (`not_started` / `in_progress` / `submitted`), `completion` (0–100), `submitted_at` | The client (Client onboarding module) and the team (Projects module) | The client, and the team with `projects.edit`; `updated_by` must be the person saving |
| `client_intake_secrets` | Logins the client shares (`domain_login`, `domain_password`, `gateway_login`, `gateway_password`, and `gateway_key_secret` when the client can't connect the gateway themselves), sealed with `APP_ENCRYPTION_KEY` (`encryptSecret`) before they reach the database | Only agency staff with `onboarding.view_secrets` (agency owners and admins by default) | Only through `app.save_intake_secret` (anyone who can fill in the intake). An empty value removes it |

- The client can save a login but never read it back. `app.intake_secrets_saved` tells the form which logins are
  saved and when, never the values.
- The audit log records which columns changed, never the values.
- The sections and questions are defined once in `packages/core/src/client-intake-form.ts` (`INTAKE_SECTIONS`), which
  the form, the completion percent and the agency view all use. `parseIntakeSection` keeps known questions only and
  drops logins and the gateway Key Secret, so they never end up in `answers`.
- Completion counts the required questions shown to the client. Section E (getting started) replaces the main
  programme questions when the client says they have no paid programme yet.
- A submitted intake stays submitted when the client corrects an answer later.

### The form

The client fills it in on the Dashboard's **Onboarding** tab (`/s/<account>/dashboard/onboarding`; the old
`/onboarding` and `/onboarding/intake` addresses redirect there). The team can open the same tab; their changes save
to the client's answers, and **Responses & logins** shows the team's view below.

- **A step-by-step wizard** (docs/ONBOARDING-REVAMP.md §3): a row of steps across the top (Your details, Your
  business, Your domain, Payment gateway, Meta access, Sections A–E, Your files), one step at a time with **Back** and
  **Next**, and Submit on the last step. Each step can be opened from the row; the open step is kept in the address
  (`?step=<section>`, `files` for the uploads), and without one the form opens at the first step that isn't complete,
  so the client picks up where they left off. Questions from Section A on show an example as placeholder text, and the
  pillar map starts with four rows, each with an example (`examples` on the table field).
- **Meta step**: "Open Meta Business settings" (the Partners page) and **Show me the process**, a five-step guide with
  an illustration of each screen and the agency's Meta Business ID to copy (Agency settings › Client onboarding).
  The illustrations are drawn in the app (not screenshots), so they follow light and dark mode.
- Each section saves itself a moment after the client stops typing. Logins have their own Save button, are sealed on
  save and show only "Saved securely" afterwards. Saved logins count towards completion.
- **GST:** a GSTIN is checked (format and check digit) and, with the legal name, written into the account's business
  profile used on GST invoices (`applyIntakeTaxProfile`). For people who can't edit settings it waits for the team
  (`answers.business.taxProfile = "pending"`).
- **Razorpay:** Connect checks the Key ID and Key Secret with Razorpay and saves them in Payments like Settings ›
  Payments does (`connectIntakeGateway`). Clients who can't connect payment accounts send the Key Secret sealed to the
  team instead (`gateway_key_secret`, `answers.payment.gatewayStatus = "sent"`). Instamojo and Cashfree use the login.
- **Steps tick themselves** (`syncIntakeSteps`, never unticking) on the client's open projects:
  "fill in the worksheet" once every question section that applies is complete or the client presses Submit;
  "domain access" once the domain section is complete (with the login route, both parts saved); "payment gateway"
  once Razorpay is connected, the Key Secret sent with the Key ID, or the gateway login and password saved; "Meta
  access" once they confirm partner access. The steps' guides open the form at their section.

### Files (logo, photos, testimonials)

The form's last part, **Your files**, takes the client's logo, photos of them and testimonials (images, and MP4 / MOV
videos for testimonials) straight into the media library: logo and photos in **Brand**, testimonials in
**Testimonials**, tagged `onboarding` plus the kind (`logo`, `photo`, `testimonial`). The first file of a kind ticks
"Upload your logo", "Upload your photos" or "Upload testimonials & case studies".

- Files are stored with the person's own Supabase session (Storage RLS). Clients usually have only the Client
  onboarding module, which doesn't open the media library, so migration 0284 adds a narrow path for them:
  `app.onboarding_upload_can(path)` lets people with the form add files at `<account>/brand/<file>` or
  `<account>/testimonials/<file>` only, and the `media_assets_onboarding_*` policies let them add rows tagged
  `onboarding` in those two folders, see those rows (the team sees them too), and archive the ones they added.
  They never see the rest of the library.
- Images go through the server (type and size checked, must be a readable image, up to 10 MB); videos go straight
  from the browser to Storage on a one-time upload address (up to 50 MB), then get recorded.
- Removing a file archives it (as everywhere in the library); a step that already ticked stays ticked.

### The team's Responses & logins

The Onboarding tab's **Responses & logins** (`?view=responses`, for people with Projects) shows the client's answers section by
section (pillar table included), how far the form is, and what's waiting for the team:

- **For the team to finish**: the GST details to add to the business profile, and a Razorpay key the client sent for
  the team to connect (the client can't connect it themselves without Payments). Connecting uses the sealed secret,
  checks it with Razorpay, saves it into Payments and then deletes the sealed copy.
- **Shared logins**: domain and payment-gateway logins. People with `onboarding.view_secrets` (agency owners and
  admins) can show and copy each one; the value is fetched only when they press Show, never put in the page. Everyone
  else sees only "Saved <date>".
- **Files**: the uploads by kind, with a link to the media library.
- **Use for CAM inputs**: fills a funnel's CAM inputs in Project Studio (or the account's, with no funnel) from the
  intake: coach name, story, credentials, guarantee, buyer notes (audience, method and positioning answers), logo and
  coach photos. It fills only empty fields, so nothing the team wrote is overwritten.

- **Email the form link** (people who can edit projects, while the form isn't submitted): sends one of the client
  account's own people (its admins, and members with Client onboarding) a one-time sign-in link that opens the form.
  It's Supabase's magic link with `shouldCreateUser: false`, so it never creates an account: someone who hasn't
  accepted their invitation yet gets "resend their invitation from Team" instead. The person signs in as themselves,
  so RLS applies as usual and nothing about the form is public (it has file uploads, which public forms never get).
  No MCP tool sends it, since it emails a client.

### Sign-in links

Anyone can ask for one on the sign-in page: **Email me a sign-in link** (`/login?mode=link`, keeps `next`). An
address with no account gets a clear error, under the sign-in codes' limits (docs/ARCHITECTURE.md "Sign-in codes"). Links are sent from a client without session storage, so they
work on whichever device they're opened (no PKCE verifier needed): with the Send Email Hook on, the link carries a
`token_hash` and `/auth/confirm` verifies it; without it, Supabase puts the session in the address's #fragment, which
`/auth/confirm` passes to `/auth/link`, where the browser hands the tokens to the server (`adoptLinkSession`, which
checks them with Supabase) and then opens `next`. Code: `apps/web/src/lib/supabase/sign-in-link.ts`.

## Dashboard tabs

docs/ONBOARDING-REVAMP.md §2. The client account's sidebar no longer lists **Client onboarding** or **Projects**; the
Dashboard has tabs instead: **Dashboard | Onboarding | Project overview** (Space and Docs follow). The Onboarding and
Project overview tabs show for people with Client onboarding (the client) or Projects (the team).

- **Dashboard**: the project at a glance (`ProjectPulse`: onboarding or project progress, what's waiting on the
  client, updates), then the usual widgets. Only the client's own visits mark updates read.
- **Project overview** (`/s/<account>/dashboard/project`, another project with `?project=<id>`): the tasks as a
  **List**, a **Board** (to do / doing / with the client / done) or a **Timeline**; the team also gets the status menu,
  Team notes beside the tasks (docs/COMM-HUB.md "Team notes"), "Where it stands", New project, Edit project, the funnel
  type and Delete. With no project the team sees
  the funnel type and Launch.
- **Road to launch** (`RoadCard`; `buildJourney`, `roadHeadline` in `packages/core/src/project-journey.ts`): across the top
  for the team and the client, in the Client Hub too. The stage ("Stage 2 of 5 · Copy & Creatives"), the expected go-live
  day, what the client owes, done / with us / with the client, and each milestone with its date (~ is an estimate from the
  phase's due rule), grouped into getting set up, the build and going live. "You're here" is the first step still open; a
  sign-off counts once there's something to sign. On a narrow card it's a short list of steps. Wording is per audience.
- **Tasks** (`ProjectBoard`): one card. The phase in hand is open, finished ones are under **Completed**. A task can be ticked (or
  unticked) in any phase, whatever is still open in the phases above it, here and in the Client Hub; the client ticks their own
  tasks the same way (`app.set_client_task`), the team's stay read-only for them. Only a task with **Waits for** set in its
  template (docs/ONBOARDING-REVAMP.md "Task timing and order") needs that one task done first. Task dates come from
  `taskDates`, the same calendar as the road and the Timeline. A task's badge is who it's with and the "Assign to" menu.
- **Status** (`StatusSelect`): the pill next to the name; a pick shows at once, saves, and goes back with the reason if it
  fails. The client's is read-only (`StatusPill`).
- **Onboarding still missing** (`onboardingMissing`): the project is open to the client from the start. Until every required
  onboarding step is done, the client sees **Finish your onboarding** on top (the steps, each with its link) and the team a
  note of what's missing; ticking a step by hand counts. Only the account's own onboarding lock
  (docs/ONBOARDING-REVAMP.md "Onboarding lock") keeps the client out. Code: `packages/core/src/client-workspace.ts`
  (`getClientWorkspace`, `onboardingChecklist`).
- Old addresses redirect: `/projects` and `/projects/<id>` to the Project overview (`?tab=intake` to Responses),
  `/onboarding` and `/onboarding/intake` to the Onboarding tab.

MCP tools: `get_client_intake` (answers, completion, files, what's waiting; logins are listed by kind only, never their
values) and `use_intake_for_cam_inputs`.

Code: `packages/core/src/client-intake.ts` (`getClientIntake`, `saveIntakeSection`, `submitIntake`, `saveIntakeSecret`,
`readIntakeSecrets`, `listIntakeUploads`, `registerIntakeUpload`, `removeIntakeUpload`, `getIntakeOverview`,
`readIntakeSecret`, `teamConnectIntakeGateway`, `applyIntakeToCamInputs`, `intakeLinkRecipients`). Migrations 0282, 0283 and 0284.

## Agency projects page

`/agency/<id>/projects` lists every client's project. Statuses: **Onboarding**, **In progress**, **Pending approval**,
**Launched**, **On hold**, **Closed** and **Archived** (migration 0285 widened `projects_status_check`).

- **One split view** (no layout switcher, no "My clients / Everyone's" or "Managed by me" toggles). Left: the
  **Clients** list, grouped **Active** (Onboarding, In progress, Pending approval, Ready to launch), **Launched**,
  **Paused** (On hold) and **Closed** (folded until opened); archived projects aren't listed. Each row is the client's
  initials, name (plus the project's name when a client has more than one), an Overdue flag and a status dot.
  Right: the chosen project (`?open=<project id>`; the first listed one on a wide screen): status menu
  (`setProjectStatus`, needs `projects.edit`; RLS applies), progress, manager, next due date, the team's next steps
  with who each is assigned to, what's waiting on the client, the client links and the full board (tick, assign, add
  and edit tasks; changes go through `agencyBoardAction`, the same `applyBoardOp` and RLS as the project page).
  "Open full project" goes to the project page. Assigned team tasks also show on that person's **My board** (below).
  Rows are links fetched ahead when pointed at, so switching clients is quick. Old `?layout=` and `?who=` addresses
  just show the split view.
- **On a phone** the two take turns: the Clients list first; choosing a client shows its project with a "← Clients"
  link back.
- The client's Dashboard tabs stop showing a project once it's Closed or Archived.
- **Archived is the agency owner's only**: nobody else can archive a project, or change, delete or bring back an archived
  one, and a client whose projects are all archived leaves the Client Hub for the rest of the team
  (docs/COMM-HUB.md "Archived clients").
- **New project** (button on the page): pick the client account, the template (VSL, Webinar, CAM or an empty board),
  status, manager and client links. It's created as the signed-in person, so RLS needs the Projects module and
  `projects.edit` in that account.
- **Project on creation** (docs/ONBOARDING-REVAMP.md "Project on creation"): the "New client account" dialog asks for
  the **Funnel type** (required for managed client accounts, the agency's first type picked for you). The account is
  created with its project at once (`createClientAccount` → `launchProjectIfNone` → `launchProject`): named after the
  type, in Onboarding, with its template, managed by whoever created the account; onboarding steps the intake already
  covers are ticked. Self-managed and internal accounts get no project. Setting a funnel type later on a managed
  client account without a project launches it the same way (`setFunnelTypeAction`, MCP `set_funnel_type`).
  Changing the type of an account that has a project can rebuild the project's board (`changeFunnelType`): every phase
  but Client Onboarding is replaced and the project is renamed if it still had its funnel name. The type is stored in
  `sub_accounts.funnel_type`, set through `app.set_funnel_type` (projects.edit). Migrations 0500, 0501.
- Statuses include **Ready to launch** (between Pending approval and Launched).

- **Assign to**: each team task on a project's board has an assignee menu (people on the agency team). The task then
  is a card in that person's **My board** To do (`team_tasks.project_task_id`, one card per task, migrations
  1422/1423). The database keeps the card in step (`app.sync_project_task_card` on `project_tasks`): assigned → a card
  in To do; reassigned → it moves to the new person's To do; ticked/unticked → Done/To do; renamed → the title follows;
  unassigned, made a client task or deleted → the card goes (a card already in Done stays, unlinked, as history). The
  other way goes through the app: a card dragged into or out of Done calls `app.board_set_project_task` (the assignee
  may tick their own task even without the Projects module; anyone else needs the project rights; the task's
  `depends_on` rule still applies), handing the card to a colleague reassigns the task (`app.hand_team_task`), and
  **Unassign me** clears the assignee (`app.board_unassign_project_task`). Doing lives only on the board.
- **Done on My board** shows cards done in the last 10 days (`DONE_DAYS`, worked out when the board loads: no job).
  **Archive** (`team_tasks.archived_at`) clears them now. Older and archived ones are listed under **Previous done**
  (`listPreviousDone`), where **Reopen** moves one back to To do. MCP: `get_team_board`, `list_previous_done`,
  `archive_team_tasks`, `unassign_team_task`, `update_team_task` (status syncs the project task).

MCP tools: `set_project_status`; `edit_project_board` takes `{ op: "assignTask", id, assigneeId }` (null clears it);
`create_project` accepts the new statuses and every funnel type; `create_client_account` takes `funnel_type` (the old
`project_template` values still work) and starts no project; `set_funnel_type` (optionally rebuilding a project) and
`launch_project`.
