---
title: Client onboarding and projects
summary: The client fills in the onboarding form (details, domain, payment gateway, Meta access, business questions and files), and the agency tracks the build in a project with tasks, a board and a timeline that unlocks for the client after onboarding.
area: onboarding
position: 250
---

When an agency builds something for a client (for example a webinar or VSL funnel), two things happen in the client
account:

1. **Onboarding**: the client fills in one step-by-step form with everything the team needs: their details, business,
   domain access, payment gateway, Meta access, questions about their offer, and their logo, photos and testimonials.
2. **Project overview**: the agency tracks the build as a project with phases and tasks. The client sees what is
   waiting on them, what the team is doing and the road to launch.

Both live on the account's **Dashboard** as tabs: **Dashboard | Onboarding | Project overview** (plus **Library**).
There are no separate menu items for them.

## Who can use it

- **Onboarding** module (`onboarding.view`, plus `onboarding.manage`): the client's people fill in the form and
  see their project. Give it to the client's team members on the Team page.
- **Projects** module (`projects.view` to see, `projects.edit` to change): the agency team's side. Team people see the
  answers, shared logins, the full project and the tools to edit it.
- The Onboarding and Project overview tabs show for anyone with either module. The agency's own team sees the team
  view. Everyone who signs in at the client-account level sees the client view, whatever their role there, the
  account's owner and admins included: only the agency's team can launch, edit or delete a project, change its status,
  funnel type or team notes.
- **Shared logins** (domain and payment gateway) can only be shown by agency people with "See logins clients share in
  onboarding" (agency owners and admins by default).

## For the client: fill in the onboarding form

1. Open **Dashboard** and click the **Onboarding** tab. A badge shows how many steps are done (for example 3/7).
2. The steps run across the top: **Your details**, **Your business**, **Your domain**, **Payment gateway**, **Meta
   (Facebook and Instagram) access**, **A. Who you help**, **B. How you get them there**, **C. What makes you
   different**, **D. Your offer and proof**, **E. If you don't have a paid programme yet** (only if you said you have no
   paid programme), and **Your files**.
3. Use **Next** and **Back**, or click any step. The form opens at the first step that isn't complete, so you pick up
   where you left off.
4. Your answers save as you type ("Saving", then "Saved"). Questions from Section A on show examples to guide you. The
   pillar table starts with four rows and you can add more (up to 12).
5. On the last step click **Submit**. You see "Thank you! Our team has your answers. You can still change them here."
   You can change answers later and click **Submit again**. The first time you submit, a message from you also
   appears in **Team Chat** ("Onboarding submitted and completed.", or "Onboarding form submitted. A few onboarding
   steps are still to do." if some steps are still open), so the team sees it there too. Changing answers or
   submitting again doesn't post another message.

### Need help? Use Team Chat

While your app is locked until onboarding is complete, **Team Chat** and the **Library** stay open in the menu
(everything else shows a lock). Team Chat is highlighted, and a tip points at it: "Need help with the onboarding worksheet? Click **Team Chat** anytime
to message our team." On a phone the tip points at the menu button and has an **Open Team Chat** link. Click **Got
it** to hide the tip; Team Chat stays highlighted until onboarding is done, then the highlight goes away.

### Add your files in the Library

The **Library** is open while your app is locked, so you can add files at any time. It opens in your agency's client
assets folder (usually **02 Client Assets**). Open **Logos**, **Coach Images**, **Testimonials** or **Case Studies** and
click **Upload**, or drop files there. Screenshots, audio and other files are welcome too. Files in those folders count
for the matching onboarding steps. New docs and sheets open up once onboarding is complete.

### Logins and keys

- **Domain and payment gateway logins** have their own **Save** button. They are encrypted when you save ("Saved
  securely. Only our team can see it."). Nobody can read them back in the form, including you.
- **Razorpay**: enter the Key ID (starts with `rzp_live_`, or `rzp_test_` for test keys) and Key Secret (Razorpay ›
  Account & Settings › API Keys) and click **Connect**. They are checked with Razorpay and saved in Payments. If you
  can't connect payment accounts yourself, the Key Secret is sent encrypted to the team instead ("Sent securely to our
  team"), and they connect it. Instamojo and Cashfree use the login.
- **GST**: a GSTIN is checked (15 letters and numbers, like 29ABCDE1234F1ZW) and, with the legal name, added to the
  account's business profile for GST invoices. If you can't edit settings, it waits for the team.

### Meta access

The Meta step asks you to add your agency as a partner in Meta Business settings.

1. Click **Open Meta Business settings**, or **Show me the process** for an illustrated guide.
2. In Business settings, under Users, choose **Partners**, press Add, then "Give a partner access to your assets".
3. Enter the agency's **Partner business ID** (shown in the guide, with a copy button).
4. For each kind of asset (Pages, Instagram accounts, Ad accounts and Datasets), pick yours and turn on full control
   ("Everything"), then **Save changes**.
5. Back in the form, tick "I've added you as a partner". The team checks the access on their side.

### Your files

Add your logo, photos of you, and testimonials and case studies. They go straight to the team, so there's no need for
Google Drive.

- **Your logo**: the best-quality file you have (a PNG with a transparent background is ideal).
- **Photos of you**: for the "About" and "Meet the founder" parts of your pages.
- **Testimonials and case studies**: screenshots, before-and-after results, or short videos.
- Images and videos of any common kind, iPhone photos included, up to 20 GB each. An upload that's interrupted carries on
  where it stopped: choose the same file again.
- Files land in the account's [Library](/help/library) (Logos, Coach Images and Testimonials folders). You can remove
  files you added yourself.
- Already sent your files to the team? Files they put in the Library's Logos, Coach Images, Testimonials or Case
  Studies folders (or a folder inside them) show here too, marked **In your Library**, and count for the step. You
  don't need to upload them again. The team removes those in the Library.

### Steps tick themselves

As you complete the form, the matching onboarding steps on your project tick themselves: the form (once every section
that applies is complete, or you press Submit), logo, photos, testimonials, Meta access (when you confirm partner
access), payment gateway (Razorpay connected, the Key Secret sent, or the gateway login saved) and domain access.

## For the client: the project overview

- Until onboarding is complete, the **Project overview** tab shows a lock and "Your project overview unlocks after
  onboarding" for everyone on the client's side, the account's owner and admins included, with the seven steps (**Onboarding form (worksheet)**, **Logo**, **Coach photos**, **Testimonials &
  case studies**, **Meta (Facebook + Instagram) access**, **Razorpay keys or login**, **Domain / DNS access**) and a
  link to each.
- If the team hasn't started a project yet, you see "Your project will appear here".
- Once unlocked, you see the project's progress, a **Waiting on you** list (approvals and other things only you can
  do, each with a short guide), the tasks as a **List**, **Board** or **Timeline**, and the **Road to launch**.
- Your **Dashboard** tab also shows a project card: progress, what's waiting on you, and updates.

## For the team: review answers and logins

1. Open the **Onboarding** tab. You see "You're seeing the client's form. Changes you make here save to their
   answers."
2. Click **Responses & logins** to see:
   - **Onboarding form**: the status (Not started, In progress, Submitted), completion and every answer by section.
   - **For the team to finish**: GST details waiting to go into the business profile (**Add to business profile**),
     and Razorpay keys the client sent (**Connect Razorpay**, needs an agency owner or admin). Connecting checks them
     with Razorpay, saves them in Payments and deletes the sealed copy.
   - **Shared logins**: domain registrar and payment gateway logins and passwords. Agency owners and admins can press
     Show and **Copy** each one. Everyone else sees only when it was saved.
   - **Files**: uploads by kind, with **Open the Library**.
   - **CAM inputs**: **Use for CAM inputs** copies the founder's name, story, credentials, guarantee, buyer notes, logo
     and photos into a funnel's CAM inputs in [Project Studio](/help/project-studio) (or the whole account's). Only
     empty fields are filled.
3. **Email the form link**: pick a person under **Send the link to** (the account's admins and members with Client
   onboarding) and send a one-time sign-in link that opens the form ("Sign-in link sent. It opens the form and works
   once."). It never creates an account: invite the person from the Team page first. Available while the form isn't
   submitted.

### Files you put straight into the Library

If you have the client's logo, photos or testimonials already, put them in the Library's **Logos**, **Coach Images**,
**Testimonials** or **Case Studies** folder (or a folder inside one), from the app or with `upload_media`,
`upload_library_file` or `move_library_files`. They count for the client's **Upload your logo**, **Upload your
photos** and **Upload testimonials & case studies** steps straight away, show under **Your files** on the client's
form, and the Project overview unlocks once the other steps are done too. Files that were there before the project
count the next time anyone opens the Dashboard. Archiving a file takes it off **Your files**; a step that's already
ticked stays ticked.

## For the team: launch and run the project

### Pick the funnel type and launch

When the client account is created, the agency picks a **Funnel type** (Free webinar, Paid webinar, VSL call booking,
Paid VSL call booking, Long-form call booking, CAM, Lead magnet, or decide later). No project is made yet.

1. Open **Dashboard → Project overview**.
2. In the **Funnel type** card, pick the type and click **Save** (or leave it as **Not decided yet**).
3. Click **Launch project**. The project is named after the type (for example "Paid Webinar Funnel"), starts in
   **Onboarding** with that type's tasks, and is managed by you. Onboarding steps the form already covers are ticked.

The client can start onboarding before you launch. To change the type later, pick a new one; tick **Also rebuild the
project's tasks (replaces every phase except Client Onboarding)** to rebuild the board.

Need a different board? **New project** lets you name it, choose **Start from** (a template or **Empty board**), the
**Status** and the **Project manager**.

### Work the tasks

- **Road to launch** (top of the page): the stage the project is at, when the ads are expected to go live, what it's
  waiting for, how much is done (done, with us, with the client), and every step from onboarding to launch with its date.
  Dates marked **~** are estimates and move as work is finished. Your client sees the same road, written to them.
- **List** view: phases and tasks. **All**, **Team** and **Client** show whose tasks; **Filter** hides done tasks or shows
  one person's. Add a task with **New task** or "Add a task…" at the end of a phase; a web address in its name can be
  clicked. Click a task's badge (for example **ASR Team** or **Client**) to **Assign to** a team member or hand it to the
  client. **⋯** on a task or phase edits it, moves it up or down, or deletes it. Tick tasks as they are done.
  Due dates can count in business days after onboarding is complete or after the client approves (Saturdays and
  Sundays are skipped). Later phases can be locked until the phase above is complete.
- **Client approval** tasks: the client signs off on the work listed before it. The project shows "Waiting for client
  approval" until they do.
- **Board** view: columns **To do**, **In progress**, **Waiting on client** and **Done**.
- **Timeline** view: phases as bars against their due dates.
- **Status**: click the status next to the project's name and pick another; it saves at once. **Onboarding**, **In progress**, **Pending approval**, **Ready to launch**, **Launched**, **On hold**,
  **Closed** and **Archived**. Closed and archived projects stop showing on the client's Dashboard. The
  client sees the status but can't change it.
- **Where it stands**: progress, what's waiting on the client, team to-dos and the manager, plus **New project** and
  **Edit project**.
- **Team notes** (beside the tasks; **Team notes** at the top on a phone): your agency's private notes on this client, in
  tabs. Click and type; they save by themselves. The client never sees them. See
  [Agency board, chat and projects](/help/agency-board-chat-and-projects). **Project notes** is the project's own tab.
- **Delete project**: removes its phases, tasks and notes (the client's onboarding answers and files stay). It can't be
  undone.

While onboarding isn't complete, the team still sees the whole project (it's your board), with a note: "Your client
can't see this yet. It unlocks for them when onboarding is done (3/7)", the steps still missing, **See onboarding** and
**Preview as client**, which shows the locked page exactly as the client sees it. The Project overview tab shows an
eye-off icon for the team (a lock for the client). If a step was covered another way (for example access given on a
call), tick it on the list.

Several projects? A switcher at the top lets you move between them.

The agency's own **Projects** page lists every client's project with a table, board and side panel. See
[Agency board, chat and projects](/help/agency-board-chat-and-projects).

## How it connects

- **Library**: onboarding files go to the [Library](/help/library) and are filed into the right folders.
- **Payments**: a connected Razorpay key appears in [Payments](/help/payments).
- **Account settings**: GST details go into the business profile ([Account settings](/help/account-settings)).
- **Project Studio**: answers can fill the CAM inputs ([Project Studio](/help/project-studio)).
- **Team**: give client users the Onboarding module from [Account team](/help/account-team).

## Use it from AI apps (MCP)

- `get_client_intake`: the answers, completion, files and what's waiting (logins are listed by kind only, never their
  values).
- `use_intake_for_cam_inputs`: fill CAM inputs from the answers (empty fields only).
- `list_projects` and `get_project`: projects with their phases, tasks, notes and links. For the client's own logins,
  a project that's still locked shows only its name (and, in `get_project`, the onboarding steps), and team notes are
  never shown.
- The tools below change the project, so they work for the agency's team only.
- `set_funnel_type`: set the funnel type, optionally rebuilding a project.
- `launch_project`: launch the project for the funnel type.
- `create_project`: a new project from a template.
- `set_project_status`: change the status.
- `edit_project_board`: add, edit, tick, move and assign tasks and phases.
- `save_project_notes`: replace the team notes and links.
- `apply_project_template`: add a funnel type's phases and tasks to a project (or replace them).
- `apply_intake_gst_details` and `connect_intake_razorpay`: use the GST details or Razorpay keys the client shared.
- `send_onboarding_form_link`: email one of the client's own people a sign-in link to the form (the AI should ask
  first).
- For the client: `get_onboarding_form` shows the questions and answers, `save_onboarding_answers` fills a section,
  `submit_onboarding_form` marks it done, `remove_onboarding_file` takes a file out and `set_onboarding_step` ticks a
  step. Logins, secret keys and file uploads are added in the app.

## Troubleshooting

- **"Some answers couldn't be saved. Check the sections marked in red."** Fix the marked answers; they save again on
  their own.
- **"That GSTIN doesn't look right. It's 15 letters and numbers, like 29ABCDE1234F1ZW."** Check the GSTIN.
- **"Razorpay Key IDs start with rzp_live_ (or rzp_test_ for test keys)."** Copy the Key ID from Razorpay again.
- **"You can only remove files you added yourself."** Ask the team to remove it.
- **"Only agency owners and admins can see shared logins."** Ask an agency owner or admin.
- **"The business profile couldn't be saved. Open Settings › Business profile to finish it (an address and an invoice
  prefix are needed)."** Complete the business profile in settings.
- **"Pick the client's funnel type first."** Choose a funnel type before launching.
- **"Our team ticks this one off."** That step is for the team; the client can't tick it.
- **The client can't see the Onboarding tab.** Give them the Onboarding module on the Team page.
- **The client says the project is locked.** It unlocks when all seven onboarding steps are done. The team can tick a
  step by hand if it was handled another way.
- **"It says locked, but I can open it."** You're on the agency's team: the lock is for the client only. Use
  **Preview as client** to see what they see.
