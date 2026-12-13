---
title: Project Studio (AI generators and client reviews)
summary: Write drafts and send them to the client for review, and run AI generators for CAM funnels: sales page copy, ad copy, nurture sequences, sales and thank-you pages, product mockups, LMS banners and Meta image ads.
area: project_studio
position: 260
---

Project Studio is where the agency prepares work for a client and gets it approved. It has two parts:

- **Drafts and reviews**: documents (copy, scripts, outlines) that you write, send to the client for review, and that
  the client approves or sends back. Only approved versions are used to build pages and automations.
- **Generators**: AI tools that use the funnel's **CAM inputs** to write sales page copy, image ad copy and nurture
  sequences, build the sales and thank-you pages, and make product mockups, LMS banners and Meta image ads.

Open it from **Project Studio** in the left menu of a client account.

## Who can use it

The **Project Studio** module must be on the account's plan. Permissions:

| Permission | What it allows |
| --- | --- |
| Open Project Studio (`project_studio.view`) | See drafts, jobs and AI spend |
| Edit drafts (`project_studio.edit`) | Create and edit drafts, edit CAM inputs, restore versions, import from Google Drive |
| Send for review (`project_studio.send_for_review`) | Send a draft to reviewers |
| Comment (`project_studio.comment`) | Comment on a review |
| Approve or request changes (`project_studio.approve`) | Approve a review or send it back |
| Generate with AI (`project_studio.generate`) | Run generators. Super-admin-only. |
| Edit copy in review (`project_studio.edit_copy`) | Change copy that is already in review. Super-admin-only. |

"Generate with AI" and "Edit copy in review" are switched on for an agency by the platform owner. After that the
agency owner gives them to the roles that should use them. Client roles never get them automatically.

The **Client reviewer** role is made for clients: it can open Project Studio, comment, and approve or request changes.

Generators run on your agency's own AI keys (set by your agency under AI settings), or on this account's own key for a
provider if it added one in **Settings → AI**. Each run is logged with its
cost. Your agency can set a monthly AI budget per client account.

## Drafts and reviews

### Create a draft

1. Click **New draft**.
2. Enter a **Title** (for example "Landing page copy") and create it.
3. Write the content and click **Save**. Every change keeps the previous version.

To bring in documents you already have, click **Import from Google Drive** and pick up to 10 Google Docs, Sheets,
Slides or text files. Each becomes a draft (Sheets come in as plain text tables). This only shows when your platform has
set up Google Drive access.

### Send for review

1. Open the draft and click **Send for review**.
2. Optional: add a **Message**, **Email reviewers** (comma-separated addresses, for example `client@business.com`),
   and a **Password for the no-login link**.
3. Click **Send**. The current draft is frozen for review. Reviewers get an email with a sign-in link and a no-login
   link that lasts 14 days. You see "Ready for review. Share the link below."

Under **No-login review links**, click **New link** to make another one, or **Turn off** to disable a link. A guest
opening a link adds their name, can comment, and can approve or request changes. Password-protected links ask for the
password first.

### Approve or request changes

People with "Approve or request changes" (including client reviewers) open the item and click **Approve** or
**Request changes**, and can comment. The item's status shows as **Draft**, **In review**, **Changes requested** or
**Approved**. An item with an approved version shows "Has an approved version" even while a newer draft is being
worked on.

People with "Edit copy in review" can use **Edit copy in review** and **Save copy** to fix copy under review; the change
is logged in the comments.

### Version history

At the bottom of an item, **Version history** lists every earlier version with who replaced it. Editors click
**Restore** to bring one back.

## Generators

### 1. Fill in the CAM inputs

1. At the top of Project Studio, pick the **Funnel** (or **No funnel** for copy that doesn't need one).
2. Click **CAM inputs**. They are used by every generator for this funnel. Nothing is invented: leave a field empty and
   the generator asks for it.
3. Fill in what you have: **Course name**, **Unique mechanism (UM) name**, price, **Refund / guarantee terms**, **Module
   titles, exact, one per line, in order**, **Bonus titles, one per line** (Title | value), **Coach name**, **Origin
   story**, **Credentials with hard numbers**, **Testimonials, one per line** (Name | quote | result), **Buyer notes**,
   next programme, VSL link, **WhatsApp group link**, **Course / community login link**, **Logo URL (transparent PNG)**,
   **Brand colours**, fonts, **Coach photo URLs, one per line**, and **Module that unlocks the assessment call** (default
   3).
4. Click **Save inputs**.

Tip: on the Onboarding tab, the team's **Use for CAM inputs** fills these from the client's onboarding answers (only
empty fields). See [Client onboarding and projects](/help/client-onboarding-and-projects).

If required fields are missing, a generator stops before it starts with "Fill these in first: …".

### 2. Run a copy generator

Click a card to start it. "Started. It runs in the background; this list updates as it goes."

- **Sales page copy**: a long-form CAM sales letter, scored against the copywriting playbook. It rewrites weak parts up
  to twice until it scores 90 or more; otherwise it shows the score and the weak sections.
- **Image ad copy**: 5 buying-angle concepts, each with on-image copy, a caption and 2 to 3 Meta headlines.
- **Nurture sequences**: 15 recovery emails, 20 buyer emails, the assessment unlock sequence, call-booking messages and
  six weeks of WhatsApp group posts. Needs the course name, coach name and module titles. No funnel needed.
- **Build sales + thank-you pages**: builds the funnel's sales page and thank-you page from the **approved** sales copy.
  The pages are saved as drafts and never published. Needs a funnel.

Generated copy is saved as a draft item in Project Studio. Send it for review, then build pages from the approved
version. The image ad generator reads the approved ad copy.

The four standard inclusions (Community Access, Weekly Calls With the Coach, Mobile App Access and the Complimentary
1:1 Assessment Call) are always added to the offer.

### 3. Run an image generator

Image generators need a funnel and a logo in the CAM inputs.

- **Product mockups**: a 3D box per module and bonus, then the mega bundle, saved as transparent PNGs to Product Boxes.
- **LMS banners**: 1280x720 banners for the course, each module and each bonus, in the mockups' style. Needs a finished
  mockups run first.
- **Meta image ads**: every approved ad concept in 1:1, 4:5 and 9:16. Needs approved ad copy. Coach photos keep the
  person's likeness; with none, no person is shown.

For each, click **Draft now**, or **Batch, cheaper, later** (half price, results within 24 hours; needs OpenAI as the
image provider in your agency's AI settings).

Drafts are made at medium quality and checked by AI (title, logo, consistency, flaws). An image that fails is redone up
to twice, then saved and marked **Needs a look**. Images land in the account's [Library](/help/library) in the right
folders.

### 4. Review a job

Click a job in the list to open it. You see the current step (for example "Writing the draft", "Scoring against the
playbook", "Making and checking the images"), the outputs and a **Cost breakdown** (**Show every call**).

- **Revise**: for copy and page builds, write what should change (for example "Make the hero punchier and add the
  guarantee earlier"). It re-runs from the last accepted copy, not from scratch. For nurture sequences only the parts
  the feedback touches are rewritten.
- **Redo selected**: tick images, add an optional note under **What to change**, and redo only those. The rest stay.
- **Approve: render high quality**: re-renders the chosen images at high quality and replaces the Library file (the
  draft is kept). The job is complete once every image is high quality.
- **Cancel**: stops a queued or running job.
- **Retry**: a job marked **stuck** (it used all its tries) goes back in the queue and carries on from where it
  stopped. Nothing it made is lost.

### 5. Turn nurture sequences into automations

On a nurture sequence item, the **Create draft automations** card turns the sequences into automations with their
triggers, waits and exit goals filled in (needs an admin with Automations):

- **Recovery emails**: from the opt-in form, every 3 days; stops when they pay. Pick the **Opt-in form (recovery)** (none
  picked = any form).
- **Buyer emails**: from the payment, Days 1 to 45. Pick the **Course product (buyer emails)** or **Any payment**.
- **Assessment unlock**: when they finish the unlock module; stops when they book. Pick the **Course (assessment
  unlock)** and **Module that unlocks the call**.
- **Call booking**: confirmation, then 24 hours, 1 hour and 5 minutes before the call. Pick the **Assessment calendar
  (call booking)** or **Any calendar**.
- **WhatsApp messages (unlock and call booking)**: **WhatsApp (QR), any time**, **WhatsApp Cloud API (free text: only
  within 24 hours of their last message)**, or **Leave them out**.

They are created switched off: check each one, then turn it on in [Automations](/help/automations). Missing link
custom values (landing page, community, WhatsApp, weekly call, assessment booking link) are created empty in a
"Nurture" folder; fill them in under [Custom values](/help/custom-values). The WhatsApp group posts stay in the item to
post by hand.

## AI spend

Click **AI spend** to see this account's AI cost for the month (any of the last 6 months) compared with the previous
month: calls, images, spend per day, by project, by person, the most expensive jobs and by model, with the budget
meter.

- At 80% of the monthly budget, a warning banner shows (and agency owners get an email).
- At 100%, new jobs are refused until the agency raises the budget. Running jobs stop with a clear error.
- Costs are charged to whoever started the job.

## How it connects

- **Funnels**: page builds update the funnel's draft pages; publish them yourself in
  [Funnels and websites](/help/funnels-and-websites).
- **Library**: images are saved to the [Library](/help/library).
- **Automations** and **Custom values**: nurture sequences become draft automations.
- **Meta Ads**: image ads from the Library can be used in campaigns ([Meta Ads](/help/meta-ads)).
- **Onboarding**: CAM inputs can be filled from the client's answers.

## Use it from AI apps (MCP)

If the account is connected to an AI app (see [MCP connector](/help/mcp-connector)):

- `get_cam_inputs` and `save_cam_inputs`: read the CAM inputs (with what's missing per generator) and change fields.
- `start_generator`: start sales copy, ad copy, page build, mockups, LMS banners or image ads (optionally in batch).
- `list_generator_jobs` and `get_generator_job`: runs with status, cost and outputs.
- `revise_generator_job`: revise a copy or page-build run with feedback.
- `redo_generator_images` and `approve_generator_images`: redo or approve images.
- `cancel_generator_job` and `retry_generator_job`: stop a job, or retry a stuck one.
- `send_document_for_review` and `review_document`: send a generated document for review, or approve or request
  changes.
- `create_nurture_automations`: draft (off) automations from a nurture document.
- `list_studio_documents`, `get_studio_document`, `create_studio_document` and `update_studio_document`: read, write
  and edit documents.
- `restore_studio_version`: bring back an earlier version.
- `comment_on_studio_review` and `edit_studio_review_copy`: comment on or edit a document in review.
- `create_studio_review_link` and `revoke_studio_review_link`: make or turn off a guest review link (links with a
  password are made in the app).

The same permissions and budget apply, and runs use your agency's AI keys.

## Troubleshooting

- **"Running generators needs the "Generate with AI" permission"** or **"Generate with AI (project_studio.generate) is
  off for you in this client account…"** The platform owner turns it on for the agency in Agency → Roles, then the
  agency owner gives it to your role.
- **"Fill these in first: …"** Add the listed CAM inputs and save.
- **Build sales + thank-you pages is greyed out.** Pick a funnel. The sales copy also has to be approved.
- **LMS banners are greyed out.** Run product mockups for the funnel first.
- **Batch is greyed out.** "Batch needs OpenAI as the image provider (Agency → AI settings)". Use **Draft now**, or ask
  your agency to switch the image provider.
- **A job says stuck.** Click **Retry**; it carries on from where it stopped.
- **New jobs are refused because of the budget.** The monthly cap is reached. Ask your agency to raise it.
- **"This review link has expired (links last 14 days). Ask for a new one."** Click **New link** on the item and share
  it again.
- **"You can't edit the CAM inputs here."** You need "Edit drafts" in this account.
