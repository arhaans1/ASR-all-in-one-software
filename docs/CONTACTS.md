# Contacts: filters, smart lists, bulk actions, tags, duplicates and tasks

The contacts list (`/s/<account>/contacts`) searches, filters and acts on contacts in bulk. Code:
`packages/core/src/contact-filter.ts` (the filter, browser-safe), `contacts.ts` (`contactWhere`, bulk helpers),
`smart-lists.ts`, `contact-merge.ts`, `contact-tasks.ts`, and the page in `apps/web/src/app/s/[subAccountId]/contacts/(list)`.

## Filters

**Filters** opens the filter builder. A contact must match every filter that's set:

| Filter | Matches |
| --- | --- |
| Search | name, company (full-text prefix), email or phone (contains) |
| Has all / any / none of these tags | up to 20 tags each, ignoring case (as automations and broadcasts) |
| Added in the last N days, added from / until | India days (Asia/Kolkata) |
| Source | the contact's source, ignoring case |
| Owner | a person on the account's team, or "No owner" |
| Has email / phone, No email / phone | blank values count as missing |
| Can get marketing email | has an email, not unsubscribed, no bounce or spam complaint |
| Deals | has a deal / has no deal, optionally in a pipeline, at a stage of it, with a status (open, won, lost, abandoned), e.g. "has an open deal in Sales › Booked" or "no deal in Sales". Shown to people with the Opportunities module; deals someone can't see don't count |
| Lifecycle stage | any of Lead, Prospect, Customer, Past customer (see "Lifecycle stage" below) |
| Field conditions (up to 10) | first name, last name, email, phone, company, source, or any custom field by key, including the tracking fields (`utm_source`, `utm_campaign`, `fbclid`…): is, is not, contains, is empty, is not empty (ignoring case). Date, date-and-time and time fields also have **is before / is after** (stored values compare in order; a day against a date-and-time field compares the day only, so "after 4 Dec" leaves out 4 Dec), and number and amount fields **is more than / is less than** (as numbers). Values in another shape, or a value that isn't a date or number, match nothing. The builder only offers the conditions that fit the field's type |

The filter lives in the address as `f=` (base64url JSON of `ContactFilter`, cleaned of empty parts), so a filtered list
can be bookmarked or shared with a teammate. The old `tag=` dropdown and `q=` search still work alongside it. Export
downloads exactly the contacts the list shows.

## Find with AI

At the top of **Filters** on the contacts list: describe who you want in plain words ("VIP leads from Instagram in the
last 30 days without a deal", "patients whose renewal date is before 1 January", "contacts Asha owns with an open deal
in Treatments") and click **Find with AI** (or press Enter). The account's own AI key (Settings → AI; one AI request
from the plan, billed to the client's Claude, ChatGPT, Grok or OpenRouter account) turns it into the list's own filters,
which fill the dialog for you to check, change and **Apply** (or save as a smart list).

- The AI sees the account's tags, contact fields (with their types), team members and pipelines with stages, as the
  person (row-level security decides), plus today's date. It never sees contacts.
- Everything it returns is checked: tags must exist (unknown ones are left out and named under the box), field
  conditions must fit the field's type (dates, numbers), and owners, pipelines and stages must be real. An answer that
  doesn't fit gets one more try; then it says what was wrong.
- Nothing is applied or saved until you click Apply. The AI key lives under Funnels & Websites; a teammate without it
  is asked to go to an admin.

Code: `packages/core/src/contact-filter-ai.ts` (`findContactsWithAi`, `checkAiFilter`), `contacts/(list)/find-with-ai.tsx`.

## Smart lists

A smart list is a saved filter (`contact_smart_lists`), shown as tabs above the table with a live count. Members are
worked out each time the list opens, so contacts join and leave as their tags, fields and details change.
The AI connector has `list_smart_lists`, `save_smart_list`, `delete_smart_list` and `search_contacts` with
`smart_list_id` (docs/MCP-TOOLS.md).

- Everyone with the Contacts module sees the account's lists; saving, renaming, reordering and deleting needs
  **Edit contacts** (RLS: `app.has_module(…, 'contacts')` to read, `app.can(…, 'contacts.edit')` to write).
- Open a list (`?list=<id>`), change its filters, and the tab shows "edited": **Save filters to this list** replaces
  them, **Save as new list** keeps both. "Clear filters" goes back to the list's own filters.
- Up to 50 lists per account; names are unique per account (ignoring case), 1–80 characters.

## Bulk actions

Tick rows (or the header box for the page) to:

- **Add tag** / **Remove tag**
- **Assign owner**: a person on the account's team, or clear the owner
- **Update field** (Edit contacts): set **Company**, **Source** or any contact custom field to one value, or tick
  "Clear this field instead". The value box follows the field's type (choices for dropdowns and checkboxes, a date or
  time picker, Yes / No); values are checked the same way as on a contact's page and in a CSV import, and read-only
  fields the app fills (tracking) aren't offered. Only contacts whose value actually changes are updated, so "Contact
  changed" automations start just for those; the message says how many already had it. `bulkSetField`
  (packages/core/src/contact-bulk-field.ts), as the person (RLS).
- **Send broadcast** (admins, with Conversations on): makes a draft broadcast whose audience is exactly the ticked
  contacts (up to 5,000) and opens the broadcast editor to write the email or pick a WhatsApp template, then send or
  schedule it (GHL's bulk "Send email / SMS"). The usual rules still apply: no email, unsubscribed or Do not disturb
  leaves a contact out, and tags can narrow it further. `createBroadcastForContacts` (packages/core/src/broadcasts.ts),
  as the person (RLS); docs/CONVERSATIONS.md "Broadcasts".
- **Add to automation**: starts an active automation for each contact at its first step, whatever its trigger.
  Contacts already in a live run of it are skipped. Needs **Edit automations**; goes through
  `app.enroll_contacts_manually()`, which only takes contacts the person can see in that account and logs a
  `workflow_events` row (`enrolled`, detail `manual`) for each.
- **Add to pipeline** (Opportunities and **Add deals**): pick a pipeline's stage; each contact gets a new open deal
  there, named after them, worth 0, owned by the contact's owner (or you). Contacts that already have an open deal in
  that pipeline are skipped (won, lost and abandoned ones don't count). `bulkAddToPipeline`, as the person (RLS).
- **Do not disturb** (Edit contacts): turn it on or off for email, WhatsApp or both. Contacts already that way are left
  alone; each changed contact gets a note saying what changed, like the switch on its page. `bulkSetDnd`.
- **Ask for a review** (Reputation on, `reputation.send`): sends review requests to up to 200 contacts at a time, skipping
  those asked in the last week or with no address on the channel (docs/REPUTATION.md "Bulk requests").
- **Merge** (2–10 ticked contacts, with Edit and Delete contacts): see Duplicates below
- **Delete** (admins). The contact's active automation runs are cancelled and broadcast messages not sent yet are
  skipped (trigger `contact_deleted`); orders, bookings and form submissions stay.

With the whole page ticked, **Select all N matching** applies the action to every contact matching the search and
filters, up to 5,000 at a time (narrow the filters for more). The server works out the contacts again from the filter
when the action runs, through RLS.

## Manage tags

Contacts › **Tags** (admins only, `/s/<account>/contacts/tags`; GHL's Settings › Tags) lists every tag in the account
with how many contacts have it. **New tag** adds a tag before any contact has it, so it can be picked in automations,
forms and smart lists straight away (it's listed with 0 contacts; a tag that already exists in any case is just
selected). Those tags are kept in `contact_tags` (read with the contacts module, added, renamed and removed with
"Edit contacts"; names unique per account in any case, 1–50 characters); tags on contacts stay in `contacts.tags`.
Pick a tag to see what else uses it (automations, smart lists, broadcasts not sent yet,
forms, calendars, products, webinars, each linked), and to:

- **Rename** it: on every contact and in everything listed. Renaming into a tag that already exists merges the two
  (a contact with both keeps one). Only the case can change too ("vip" → "VIP"). Sent broadcasts keep the old name
  (they're history).
- **Delete** it: it comes off every contact and out of the tag list. What uses it keeps the tag until you change it
  there.

Neither counts as a tag being added or removed for automations: nobody is enrolled or taken out because of it (the
same switch the duplicate merge uses, `app.merging`). Code: `packages/core/src/tag-manager.ts`. MCP: `create_tag`,
`update_tag` / `rename_tag`, `delete_tag`, `get_tag_uses`, `list_tags`.

## One number, one contact

In a client account a phone number belongs to one contact, like an email (migrations 1546 and 1547).

- **Saved one way.** Whatever is typed (`98100 00001`, `098100-00001`, `+91 (98100) 00001`, `0091…`) is saved as
  `+919810000001` by the database (`app.phone_e164`, trigger `contact_identity`). A number without a country code gets the
  account's: the country of its time zone (`app.zone_dial`), India when that isn't clear. Text that isn't a number is kept as typed.
- **The rule is the database's**, so it holds for every way in: the trigger looks for another contact with the number
  (`app.phone_digits`, with the country code), and the unique index `contacts_phone_digits_key` settles two saves at the same
  moment. WhatsApp groups aren't people and are left out, as are contacts that still shared a number on purpose when the
  index was made: migration 1547 leaves those out by id, so nothing about them is in the code.
- **Signing up, booking, buying, writing in** never fails on it. `app.match_contact` uses the contact who has the number; a new
  email typed with it is saved as another email and never replaces the main one, and the contact keeps its name (one of the
  family may have bought). When the number is one contact's and the email
  another's, the number decides, with a "Possible duplicate" note on that contact (unless only the email's contact
  already has access, orders or documents: then that one is used and keeps its own number).
- **Adding or editing by hand** (and from an AI app) is refused with whose number or email it is, and offers **Open
  contact** or **Merge**. In Add contact, Merge puts what was typed on that contact without replacing anything
  (`addToContact`); on the contact page it merges the two contacts, keeping the one they sign in with, else who bought,
  else who has more courses, else the oldest (`app.merge_order`). A contact the person may not see isn't named.
- **Imports** find the row's contact by email, then phone. Found by phone with another email: that email is kept as
  another email. A phone that belongs to someone else than the email's contact isn't saved, and the row says so.

### Other emails

`contact_emails` keeps a contact's other emails (up to 20 by hand). Each belongs to one contact in the account, finds that
contact like the main one, and is under **Other emails** on the contact page, where the team can add one, make it the
main one, turn sign-in off or on, or remove it. Messages go to the main one only.

They sign in to the member portal too, except one typed on a public page onto a contact who already has access, a paid
order or a document: anyone could type someone's number with their own email, so it's saved as **No sign-in** until
the team allows it. Asking to sign in with it sends that address an email saying which one works (`l•••@gmail.com`).

### Merging the numbers shared from before

`app.phone_duplicates(account, skip)` lists the numbers several contacts of an account have and `app.merge_phone_duplicates(account,
skip, batch, limit)` merges them, for the database's owner only (no one in the app can call them). It stops, changing
nothing, if anything would have been sent or started. Code: `packages/core/src/contact-identity.ts`.

## Duplicates

A number or email belongs to one contact (see "One number, one contact"), but people can still come in twice: once by
phone (WhatsApp, a call) and once by email (a form). **Contacts → Duplicates** lists groups of contacts whose phone
numbers end in the same 10 digits or who have the same full name, oldest first, up to 100 groups. Pick the contact to
keep and merge the rest into it; the table's **Merge** does the same for 2–10 ticked contacts. Both need **Edit
contacts** and **Delete contacts**.

`app.merge_contacts(keep, merge)` runs the merge in one transaction:

- Moves everything linked to the duplicate: notes, deals, appointments, form submissions, orders, subscriptions,
  automation runs and their history, Meta event logs and queue, trigger-link clicks, webinar watch time, community
  posts and comments, lesson comments, social comments and identities, broadcasts, course enrollments, community
  memberships and likes, webinar registrations, proposals, estimates, contracts and invoices, custom object record
  links, review requests, assignees and the portal profile. Anything that points at a contact needs a line here:
  without one, deleting the duplicate clears or deletes it.
- Where both contacts have the same thing (the same course, community, webinar session, broadcast, object record,
  assignee or portal profile), the kept contact's stays and the duplicate's is dropped. A live run of an automation both are in
  is cancelled for the duplicate.
- Conversations: the duplicate's moves over, or, when both have one, its messages move into the kept contact's
  conversation (unread counts added, the latest preview kept).
- The duplicate is removed (audited, with the person who merged), then the kept contact's blank name, email,
  phone, company, source and owner are filled from it. Tags are combined, custom and tracking fields are filled
  where the kept contact has none, the earlier "added" date is kept, and an unsubscribe on either contact stays.
- Every email of the duplicate stays as another email of the kept contact and still signs in to the member portal.
  Where both are in the same course or community, the progress, tier and access that go further are kept.
- Nothing is sent and no automation starts: `app.merging` is on for the merge, and a trigger (`a_merge_quiet`) refuses
  new automation runs while it is.
- `contact_merges` keeps what was merged: the duplicate as it was, the kept contact before it, what moved and what both
  had. The team can read it for the contacts they see; only the merge writes it. An old `/contacts/<id>` link to the
  merged contact opens the kept one, and a member signed in to the portal as the merged contact (or opening a sign-in or
  unsubscribe link sent to it) goes on as the kept one (`app.merged_into`).
- **Every merge can be taken back.** `contact_merge_rows` keeps each row a merge moved, changed, added or removed, as it was
  before and after. `select app.undo_merge('<contact_merges.id>')` (run by hand) puts both contacts back from it: courses and
  progress, tiers, points, orders, deals, messages and the rest. What happened since stays with the kept contact, and so does
  the number (one number, one contact): the one that comes back has a note about it. Of several merges into one contact, the
  newest goes first. Nobody can read the copies in the app; they go when the kept contact or the account is deleted
- The tags the kept contact gets from the duplicate don't start "Tag added" automations again (they already ran for
  the duplicate): `app.on_contact_change()` skips while `app.merging` is on for the transaction.
- A note on the kept contact records the merge ("Merged with Priya Sharma (priya@example.com).").

The AI connector has `find_duplicate_contacts` and `merge_contacts` (docs/MCP-TOOLS.md).

## Contact page

A contact's page (`/s/<account>/contacts/<id>`) is in three parts under a header, so the record reads like HubSpot,
Attio or Close: who they are and what to do next at the top, their details on the left, what happened in the
middle, and everything linked to them on the right.

- **Top bar**: **‹ Contacts / name**. Opened from the contacts list, ‹ Contacts goes back to that exact view (smart
  list, filters, tag, page; the sort is kept in its cookie anyway), and the right side shows **"3 of 128 in <smart list
  name>"** (or "in filtered contacts") with previous / next arrows (**K** / **J**). The list leaves its view, query,
  total and the ids of the page it showed in this tab's sessionStorage (`list-context.ts`); stepping past that page
  loads the next or previous 50 ids, as the person and in the same order (`contactListPageAction`, `contactIdsPage`).
  Opened any other way (a link, a bookmark, a new tab, a contact that isn't in that list), there are no arrows and
  ‹ Contacts is the whole list.
- **Keyboard** (desktop; never while typing in a field, nor with a dialog open): **J** / **K** next / previous contact,
  **N** note, **T** task, **C** log a call, **M** message (WhatsApp when it's connected and they have a phone, or for a
  WhatsApp group, else email), **/** search fields, **G** then **L** back to the list, **Esc** leaves the composer or a field (dialogs close
  on Esc themselves), **?** lists the shortcuts (also the keyboard button in the top bar).
- **Header**: avatar, name, the automatic **lifecycle stage** pill (see "Lifecycle stage"; its tooltip says why), the
  lead score, a line with job title, company and city (only what the contact gave: a city or town custom field, typed in,
  imported or saved from a form answer; never a guess from an IP address, the browser or the account's time zone, and
  nothing about the person viewing; `contactHeaderLocation` in `header-location.ts`), email and phone
  with copy buttons, when they were last contacted (newest message or call), source and the day they were added, tags
  (**+ Tag** adds one, × removes it), and status chips: **Messages blocked**, **DND: Email / WhatsApp**,
  **Portal blocked**, **Unsubscribed** and **WhatsApp group** (with **Turn off**). The owner picker sits on the right.
  Quick actions: **Message** (opens their conversation), **Call** (the composer's Log call, with a tel: link),
  **Email**, **WhatsApp**, **Book**, **Note** and **Task**, then **⋯** with Block / Unblock messages, Merge duplicates,
  Export as CSV, Copy link and **Delete contact** (last, in red, confirmed). **Email** and **WhatsApp** are always
  there; when they can't be used they're faded (`aria-disabled`, so they still take focus) and the tooltip, also shown
  as a toast on a click, says why, first match wins: no Conversations → Send permission, messages blocked, no channel
  connected ("No WhatsApp number is connected. Connect one under Conversations → Channels."), no email or phone on the
  contact, or Do not disturb on that channel (`sendBlocker` in `send-blockers.ts`). A **WhatsApp group** needs no phone:
  WhatsApp works while the group is on and its number is linked, always on WhatsApp (QR) even when the API is connected
  too; otherwise it says the group is turned off or its number isn't connected. A teammate's own portal contact can
  be messaged like anyone else; only blocking is hidden for them.
- **At a glance** strip: lifetime value (paid orders less refunds), open deals (count and value), the next appointment,
  open tasks (overdue in red), average course progress and payments (amber with the number of failed charges). A cell
  whose module the person doesn't have isn't shown.
- **About** (left): **Search fields**, **Hide empty fields** and a **Saving… / ✓ Auto-saved** marker. Contact info
  (first and last name, email, phone, company), Lead & source (lead score, source, added, last contacted) and
  Messaging preferences (a Do not disturb switch per channel, blocked state with **Unblock contact**, WhatsApp group)
  save each field as you leave it (Enter, or click away; Esc puts it back), with **Undo** in the "saved" toast.
  Then the custom field groups: only the first group with a value starts open, "Other details" comes last. They save
  themselves too, with no Save button: a list, tick box, option or date as soon as it changes, a typed field when you
  leave it or press Enter. The group is sent only when something in it changed, and the toast's **Undo** puts the
  group back as it was before that change. Form
  answers show here too: every form saves each question in its own custom field, in a group named after the form or
  in "Qualifying details" (docs/FORMS.md "Save answers on the contact"). **Billing
  details** starts closed. Which sections are open is remembered per person in this browser.
- **Tracking details** (the system group of tracking fields, read-only) always starts closed. Lead & source shows one
  line each for **First touch** and **Latest touch** ("google / cpc / Diwali sale") with **View all UTMs**, which opens
  the group with its technical details and scrolls to it. Inside, two cards: **First touch** (Source, Medium, Campaign,
  Ad set, Ad, Campaign ID, Ad set ID, Ad ID and Placement, always listed with "—" when empty, so a missing ad set or id
  shows; then the landing page, referrer, and
  the date of the first tracked form, booking, order, subscription or webinar sign-up, else the day the contact was
  added) and **Latest touch** (the same with the last page, dated by the newest of those). The source is
  `utm_source / utm_medium`, else the ad network of a click id (fbclid → "Facebook / Instagram ad", gclid, msclkid),
  else the referrer's site, else "Direct"; the Campaign ID is `utm_campaign_id`, else `utm_id` (`touchSummary` in `packages/core/src/tracking-fields.ts`, dates from
  `contactTouchDates`). Raw values (click ids, visitor and session ids, user agent, IP address, fbc / fbp) sit behind
  **Show technical details**; searching fields opens them. Each value shows once: what the cards already show (UTM
  source, medium, campaign, ad, landing and last page, referrer) isn't repeated there, and empty fields are left out.
  The other UTMs and ids are first and latest touch side by side when there's room, else stacked label / value rows (a
  container query, so phones and the narrow About column stack). MCP `get_contact` returns the same as `touches`.
- **Centre**: the **Catch-up** strip (Summarise with AI, see below), the **composer** with tabs Note · WhatsApp ·
  Email · Log call · Task · Meeting (WhatsApp and Email need Conversations' Send permission and a connected channel;
  Meeting needs Calendars → Book), and the **timeline** (see "Activity"): filter chips with counts, the pinned notes
  in an amber card on top, items grouped by day, and **Load older activity**.
- **Right**: a card per linked thing, each with a count, **+** where you can add one, and a chevron to fold it (the
  choice is remembered): Deals (stage bar per deal, **+** adds one for this contact), Appointments (upcoming with a
  date block; past ones folded), Tasks, Courses & communities (progress bars), Payments ("₹X spent"; a failed charge
  in amber with **Send link**, which emails the pay link again), **Automations** (see "Automations"), Proposals &
  invoices, **Files** (see "Files"), Reviews, and Linked records & company. A card whose module is off isn't there. Cards with nothing in them start folded where that helps (Reviews,
  Proposals & invoices, Linked records).
- **Phones and tablets** (narrower than 1024 px): tabs **Activity / Details / Overview** (`?tab=activity|details|
  overview`) instead of columns, the glance strip as a 2×3 grid, and a bar fixed to the bottom with **Message**,
  **Call**, **WhatsApp**, **Note** and **More** (a sheet with **Send an email**, booking, task, call log, block and
  delete; a faded WhatsApp or email says why, as in the header). It keeps clear of the phone's home indicator, and
  every target is at least 40 px. The tabs are a radio group (`role="radiogroup"`, arrow keys move between them) and
  CSS shows the chosen part (`group-has-[#contact-tab-…:checked]`), so a tap switches at once, even before the page's
  JavaScript has loaded; React then remembers the tab and puts it in the address. The tab row and bottom bar are
  solid (no backdrop blur, which made scrolling and taps slow on phones), and taps have no 300 ms delay
  (`touch-manipulation`).
- **Loading**: the header, About and the timeline come from the first loads; the glance strip and the right column
  stream in after (`Suspense`), so they never hold the page up.
- Permissions are the same as before: each part is read as the person (RLS), and the buttons follow their
  permissions (e.g. Delete contact for admins, Export for Contacts → Export).

Code: `apps/web/src/app/s/[subAccountId]/contacts/[contactId]/` (`page.tsx`, `record-header.tsx`, `about-column.tsx`,
`composer.tsx`, `timeline.tsx`, `linked-cards.tsx`, `automations-card.tsx`, `files-card.tsx`, `record-shell.tsx`, `record-nav.tsx`), `../list-context.ts` and
`(list)/remember-list.tsx`, `AutoSaveFields` in `components/contact-field-sections.tsx`, `updateContactField`, `contactIdsPage` and
`contactActivityCounts` and `contactTouchDates` in `packages/core`.

## Automations

The **Automations** card on the right of a contact's page (after Tasks) shows the automations the contact is in, like
GoHighLevel's "Active workflows":

- Every **running** run first, each with the automation's name (a link to it), **Running** (or **Paused** when the
  automation is switched off; the run waits and goes on once it's on again), and its next step and when: "Step 2 of 4:
  Send WhatsApp template · 16 Dec, 10:00 am" (in the account's time zone; "now" when it's due, "Finishing" past the
  last step). The step and count are over every step, branches included; the next step follows the jumps at the end of
  an If / else branch (`nextStepOf` on the compiled program).
- Then the last 10 runs that ended: **Finished**, **Failed** (with the error in red) or **Stopped**, with when they were
  added and when they ended.
- **Add** (Automations → Edit) picks one of the automations that are switched on and that the contact isn't in now, and
  starts it at the first step: the same as "Add to automation" on the contacts list (`app.enroll_contacts_manually`, so
  the same checks: a switched-off automation is refused, someone already in it is skipped).
- **Stop** (admins, on a running run; confirmed) cancels that run (`app.cancel_enrollment`): steps not done yet don't
  run. They can be added again later.
- The card isn't there without the Automations module. Everything is read as the person (RLS on
  `workflow_enrollments` and `workflows`); no new tables.

Code: `contactAutomations` in `packages/core/src/contact-automations.ts`, `automations-card.tsx`,
`automation-actions.ts` and `automation-buttons.tsx` in the contact page's folder. MCP: `list_contact_automations`
(runs with `next`, `step` / `total` and the `id` that `stop_workflow_run` takes, plus `choices` for
`add_contacts_to_automation`).

## Summarise with AI

The contact page's **Catch-up** strip (above the composer): **Summarise with AI** reads what the person can see about the contact and the
account's own AI key (Settings → AI; one AI request from the plan, billed to the client's Claude, ChatGPT, Grok or
OpenRouter account) writes 3 to 6 short lines (who they are, what they bought or booked, where a deal stands, what they
last asked and when, anything open) and one suggested next step.

- What it reads, as the person (row-level security decides, so a teammate without Conversations doesn't send messages
  to the AI): the contact's details, tags, lead score and Do not disturb, the 15 newest notes, the 30 newest messages,
  up to 10 deals (stage, pipeline, value, lost reason), appointments, tasks and paid orders.
- Nothing is saved and nothing is sent to the contact. **Save as note** adds the summary and next step as a note written
  by the person. **Refresh** writes a new one.
- The AI key lives under Funnels & Websites; a teammate without it is asked to go to an admin.

Code: `packages/core/src/contact-ai.ts` (`summarizeContact`, `contactAiContext`), the card in
`apps/web/src/app/s/[subAccountId]/contacts/[contactId]/ai-summary-card.tsx`.

## Tasks

A task is a follow-up on a contact ("Call back about the quote"): a title, optional notes, an optional due time and
an optional person to do it. Add them from the **Tasks** card on a contact's page; tick one to mark it done (who
finished it and when are recorded), or use the pencil to change it. **Contacts → Tasks** lists every task in the
account with views (all open, overdue, due today, upcoming, no due date, done) and **Mine / Everyone / Unassigned**.
"Today" and the due time you type are in the account's time zone (Settings).

- Table `contact_tasks` (migrations 0230/0231), tied to the contact (`(contact_id, sub_account_id)` foreign key, so a
  task can't point at another account's contact); deleting the contact deletes its tasks, and a merge moves them to
  the kept contact.
- Who sees what: anyone with Contacts sees the tasks of contacts in their scope, plus every task given to them (even
  on a contact owned by someone else). Adding a task needs the contact to be in your scope.
- The assignee must be someone who can open the account (`app.contact_task_guard()`), else "Pick someone on this
  account's team."
- Automations: the **Create task** step (`create_task`) adds one, due a set time after the step runs, given to the
  contact's owner, a chosen person, or nobody (docs/AUTOMATIONS-MCP.md).
- Calls and messages an automation asks for (its "Manual action" step) have their own queue, **Manual actions**, linked
  from Tasks (docs/AUTOMATIONS-MCP.md "Manual actions").
- MCP connector: `list_tasks` (view, assignee "me" / "unassigned" / id, contact), `create_task`, `update_task`
  (fields, or `done: true/false`), `delete_task`, and `list_account_people` for assignee ids.

### Recurring tasks

A task can **Repeat** (every day, week, 2 weeks, month, 3 months, 6 months or year). It needs a due time. When it's
marked done, the next one is added on the same contact with the same title, notes, assignee and repeat, due one step
after the old due time, at the same time of day in the account's time zone (so a weekly 10 am call stays at 10 am
across daylight saving). Finished late, it skips the dates already past. A month after 31 January is 28 (or 29)
February; the one after that counts from February. The list shows "Repeats every week" under the task.

- Columns `repeat_every` (1–365) and `repeat_unit` (days / weeks / months / years) on `contact_tasks`, both set or
  both empty, and a repeating task must have a due time (`contact_tasks_repeat_due_check`); migrations 0380/0382.
- `app.contact_task_repeat()` (BEFORE UPDATE OF status trigger) adds the next task and records it in `next_task_id`,
  so reopening a task and finishing it again doesn't add a second one. The new task has no creator, like tasks from
  automations, so the "Task added" trigger doesn't fire for every repeat; the assignee is kept while they're still
  on the team. Stop a task repeating by setting **Repeat** to "Doesn't repeat" before finishing it.
- MCP connector: `create_task` / `update_task` take `repeat` as `"<every>:<unit>"` (e.g. `"1:weeks"`, `"3:months"`;
  `""` or null to stop), and `list_tasks` returns it.

## Call log

Calls are made on the team's own phones (the app places no calls), so the composer's **Log call** tab on a contact's
page logs them (the header's **Call** opens it, with a tel: link to their number). It asks whether it was outgoing or incoming, **How it went** (Connected, No answer, Left a
voicemail, Busy, Wrong number), minutes (optional), when (now by default, in the account's time zone; not in the
future) and notes. Calls show in the timeline (the **Calls** chip shows only them) with who logged each one.

- Table `contact_calls` (migrations 0816/0817), tied to the contact (`(contact_id, sub_account_id)` foreign key);
  deleting the contact deletes its calls, and a merge moves them to the kept contact (`app.merge_contacts`).
- Who sees what: the same as notes, anyone with Contacts for contacts in their data scope. A call is logged as
  yourself; only the person who logged it, or an admin of the account, can change or delete it. Changes are audited.
- MCP connector: `log_contact_call` (outcome, direction, minutes, notes, `called_at`) and `list_contact_calls`.

## Call Recordings

The middle column has two tabs, **Activity** and **Call Recordings** (`?tab=recordings`; on phones **Recordings** is a fourth
tab): the contact's recorded Google Meets with player, transcript, summary and action items. A merge moves them to the kept
contact; deleting the contact deletes them with their sound. See docs/NOTETAKER.md.

## Files

The **Files** card in the contact page's right column keeps documents on the contact, like GoHighLevel's contact
documents: contracts, IDs, briefs, photos, recordings. **Upload** (or drop files on the card, or click the empty card)
adds any file the Library takes (docs/R2.md "File types"), up to 20 GB each (25 MB without Cloudflare R2). Each row shows the file's kind, name, size, date and who added
it; the name opens images, PDFs, videos and recordings in a new tab and downloads the rest, **Download** always downloads, and **Remove**
(after a confirm) deletes it for good. Anyone with Contacts sees the files of contacts in their data scope; adding and
removing need **Edit contacts**.

- Table `contact_files` (migrations 1252/1253): path, name, size, type and who added it, tied to the contact
  (`(contact_id, sub_account_id)` foreign key, so deleting the contact deletes the rows). Rows are never changed, only
  added or removed; adding is in your own name, into the contact's own folder (`<account>/<contact>/<random>/<name>`).
  Audited. A merge moves the duplicate's files to the kept contact (`app.merge_contacts`); the files stay at their
  path and stay readable, because Storage reads go by the row (`app.contact_file_listed`).
- New files go to R2's private bucket like Library files (`contact_files.storage = 'r2'`, docs/R2.md "Uploading"), in the
  contact's own folder. Files added before stay in Supabase Storage, untouched, and open as before.
- Without R2, files live in the private Storage bucket `contact-files` (25 MB). The browser uploads straight to a
  one-time address made with the person's own session (Storage's insert rule: Contacts, Edit contacts and the contact
  in scope, `app.contact_file_path_contact`), so big files never pass through the app's server; the app then records
  the file with the size and type Storage reports, and removes it again if they're wrong or the row is refused
  (`file-actions.ts`). Opening a file goes through `/s/<account>/contacts/<id>/files/<file id>`, which reads the row as
  the person and redirects to a 60-second signed link. The jobs tick removes files no row lists a day after they were
  stored (an upload that never finished, a deleted contact or account; `app.orphan_storage_files`).
- MCP connector: `list_contact_files`, `get_contact_file` (a 10-minute link), `upload_contact_file` (from a public
  link up to 20 GB, or base64; no programs or macros) and `delete_contact_file`.
  The connector has no Supabase session, so it uses the server key, only after the person's own checks (see
  CLAUDE.md).

Code: `files-card.tsx`, `file-actions.ts` and `files/[fileId]/route.ts` next to the contact page,
`packages/core/src/contact-files.ts` and `contact-file-types.ts`, `apps/web/src/lib/mcp/tools-contact-files.ts`.

## Pinned notes

The pin on a note in the timeline puts it in the amber **Pinned** card above the timeline (most recently pinned first), for
things everyone should see before calling, such as "Prefers WhatsApp" or "Only after 6 pm". The pin again unpins.
Column `contact_notes.pinned_at` (migration 0816); same access as editing notes.

## Activity

The **timeline** in the middle of a contact's page lists everything that happened with them, newest first, grouped by
day (30 at a time; **Load older activity** pages back): messages sent and received (and internal notes), logged
calls, notes, tasks added and done, appointments booked (with when they are), deals added and won, deal stage and
pipeline moves, value and owner changes, lost and reopened deals (with who made them; see "Deal history"), payments,
form submissions and automations they were added to. Chips with counts filter it: All, Notes, Messages, Calls, Tasks,
Meetings, Forms, Payments, System (deals and automations) and, for admins, **Changes** (the audit log of the contact,
its notes and tasks, and Meta events sent about them). Each **Form submitted** item opens in place (a button with
`aria-expanded`) to show every question and answer exactly as submitted (files as download links, a drawn signature
as its image, "—" for a blank answer), a **Disqualified** pill when it was, and **Open submission**, which goes to
the submission's own page (`/s/<account>/forms/<form>/submissions/<id>`: the answers, the contact, and where it came
from). The **Forms** chip shows only submissions. The filter is in the address (`?activity=call`, …; the old
kind names still work); a search box filters what's loaded. Items link to where they live. Read as the person
(`contactActivity` and `contactActivityCounts` in `packages/core/src/contact-activity.ts`): each part follows its own
module and RLS, so someone without, say, Payments sees no payments there. No new tables. MCP: `get_contact_activity`
(optional `kinds`, up to 200 items, `before` for older ones, `has_more`, and the counts per kind; form items carry
`form_id`, `disqualified` and their `answers`).

## Lifecycle stage

Every contact has a **lifecycle stage**, set automatically from payments and deals. There's no field to edit: it
changes on its own when someone pays, a deal opens or is won, or a year passes. The highest that applies wins:

| Stage | When |
| --- | --- |
| **Customer** | a successful payment (an order with an amount, a payment on an invoice, a paid invoice) or a won deal in the last 12 months |
| **Past customer** | paid or won a deal before, but nothing in the last 12 months |
| **Prospect** | has an open deal |
| **Lead** | everything else |

Fully refunded orders, ₹0 orders, pending or failed payments and void invoices don't count; a partly refunded order
still does.

- **Contact page**: a pill next to the name. Hover or focus it for why ("Customer: paid ₹2,499 on 3 Dec 2026",
  "Prospect: open deal “Braces” (₹5,000) since …"). The amount and the deal's name show only for people with the
  Payments (payments, invoices) or Opportunities (deals) module; everyone who can see the contact sees the stage and date.
- **Contacts list**: the **Lifecycle stage** filter (any of the ticked stages, saved in smart lists too) and the
  **Lifecycle stage** column (Columns). The stage counts every payment and deal, even ones the person can't open.
- **Find with AI** understands "customers", "past customers", "prospects".
- Database (migration 1251): `app.contact_stage(sub_account_id, contact_id)` (the list's filter and column; null
  unless the person can see the contact, the same check as the contacts policy) and `app.contact_lifecycle(contact_id)`
  (the pill: stage, basis, date, and the amount / currency / label only with the module). Both run
  `app.lifecycle_of`, which isn't granted to anyone. Worked out when read, so nothing goes stale and there's no tick.
- Code: `packages/core/src/contact-lifecycle.ts` (stages, labels, `lifecycleReason`, browser-safe), `contactStages` and
  `contactLifecycle` in `contacts.ts`.
- MCP: `search_contacts` returns `lifecycleStage` for each contact and takes `stages`; `get_contact` returns
  `lifecycle` (stage and why); smart lists' `filter` takes `stages`.

## Lead score

Each contact has a **lead score**, a whole number (0 for new contacts) that goes up as they show interest, for
example +10 for a form, +20 for a booking, −5 when an email bounces. Nothing changes it by itself: scoring rules and
automations do.

- **Scoring rules** (Automations → **Lead scoring**, GHL's Scoring): "when a contact submits a form / books / pays /
  opens or clicks an email / replies / gets a tag / visits a page / clicks a trigger link / attends a webinar /
  completes a course / misses an appointment / unsubscribes / has an email bounce, add (or take away) N points",
  optionally for one form, calendar, product, page, link, webinar, course or tag. Each rule is saved as an ordinary
  automation in the **Lead scoring** folder (that event as the trigger, one **Change lead score** step) and turned on,
  so it logs, pauses and runs like any other; edit, turn off or delete it on the rules page. One changed in the builder
  into something more is listed apart and edited there. A contact counts once per rule while a run of it is still
  going (runs finish within a minute). Admins only (`packages/core/src/lead-scoring.ts`). MCP: `list_lead_scoring_rules`,
  `save_lead_scoring_rule`, `set_lead_scoring_rule_status`, `delete_lead_scoring_rule` (docs/MCP-TOOLS.md).
- Change it on the contact's page (**Lead score** card) or with the **Change lead score** automation step (add,
  subtract or set). `{{contact.lead_score}}` works in messages.
- **Lead score reached** (automation trigger) starts when the score rises to a level or past it, e.g. 50 to hand a
  hot lead to sales. It starts only on the way up through the level, so a contact already above it, or whose score
  falls, isn't started again. An **If / else** step can check it too (Lead score at least 50).
- The contacts filter has **Lead score** (more than, less than, is), so a smart list can show the hottest leads.
- A custom field can't take the key `lead_score` (one named "Lead score" gets `lead_score_2`), so filters and
  merge fields always mean the contact's own score.
- Database: `contacts.lead_score` (migrations 0350/0351). The trigger `enroll_on_contact_score` calls
  `app.enroll_contact(..., 'lead_score_reached', 'old:new')`; automation steps use `app.workflow_adjust_score` (server
  only).
- MCP connector: `get_contact` and `search_contacts` return `leadScore`; `update_contact` takes `lead_score`;
  `search_contacts` filters on it with `field_conditions` (`gt`, `lt`, `is`).

## Do not disturb

Do not disturb is set per channel (**Email**, **WhatsApp**) on a contact's page (About → Messaging preferences, a
switch per channel that saves at once). While a channel is on nothing is
sent to that contact on it: your own messages from Conversations, automation steps, broadcasts, booking and webinar
reminders and form confirmations. The inbox shows why and doesn't let you send; a message that was already queued
before it was turned on is marked failed with "Not sent: Do not disturb is on for …". WhatsApp covers both the API and
WhatsApp (QR).

- **STOP replies**: a WhatsApp reply (or email reply in the inbox) that is just STOP, STOP ALL, UNSUBSCRIBE, OPT OUT or
  OPTOUT turns it on for that channel; START or UNSTOP turns it off. Only the first line counts, case and punctuation
  are ignored, and "please don't stop the reminders" doesn't count. Each change leaves a note on the contact.
- Turning it on or off by hand also leaves a note (who and when). A merge keeps every channel either contact had.
- The one exception is a message the person asked for just now: the course portal's sign-in link.
- Broadcasts mark these recipients "skipped: Do not disturb"; the audience count leaves them out. Automation send
  steps are skipped ("Do not disturb is on for email") and the workflow carries on. The contacts filter
  has **Do not disturb: email / WhatsApp**, and "Can get marketing email" leaves out email Do not disturb.
- Email unsubscribes (the link in marketing email) are separate and stay as they were: they stop marketing email
  (broadcasts and automation emails) but still let you reply one to one.
- Database: `contacts.dnd_channels` (`{email, whatsapp}`, checked), migrations 0238/0239. `deliverMessage` asks
  `app.message_dnd(message)` (server only) before every send; the trigger `messages_dnd_keywords` on inbound messages
  handles STOP / START.
- MCP connector: `set_contact_dnd` (channels, `[]` to turn off); `get_contact` and `list_contacts` show `dndChannels`.

## Payments and access

A contact's page shows what they bought and what they can open in its right column, under Deals and Appointments:

- **Payments** (people who can see Payments): their latest 10 orders (product, date, coupon, refunds, status) and
  their subscriptions and instalment plans (paid so far, next charge or end date, free trial, status), with the total
  they've spent (paid orders less refunds). **Open payments** goes to the Payments page for refunds and receipts.
  A subscription whose payment failed shows **Access paused** (its course and community are paused until it's paid),
  and each failed instalment or renewal is listed with its date, product, amount and **Paid later** or **Unpaid**
  (docs/PAYMENTS.md "When a recurring payment fails").
- **Courses and communities** (people who can see Courses or Community): each course they can open, with lessons done
  and where the access came from (given by hand, a purchase, an automation, a bundle), and each community or group
  they're in. **Give course** and **Add to community** pick from this account's courses and communities they don't
  have yet; **Remove** takes access away (progress is kept), and **Give back** / **Add back** returns it on the
  same record. A course given here stays if a bundle that also gave it is lost later.
- Same rules as the course's Students tab and the community's Members list: RLS on `course_enrollments` and
  `community_members` (the `courses` and `community` modules). Code: `packages/core/src/contact-access.ts`. Neither table
  has a contact foreign key, so `enrollContact` and `addContactToCommunity` check the contact is this account's first.

## Companies

**Contacts → Companies** lists the businesses your contacts work at (name, website, phone, email, billing address,
GSTIN, PAN, state, industry, notes and an owner), with how many contacts and open deals each has. A company's page shows its details, its
contacts (add one, or remove one from the company) and their deals.

- A contact belongs to at most one company. The contact's **Company** field and the link stay in step: linking a
  contact to a company sets its company name; typing a company name on a contact (by hand, on a form, in an import,
  through a merge or the MCP connector) links it to the account's company of that name, ignoring case and spaces, or
  unlinks it when there's none. The contact's page links to its company.
- Adding a company links the contacts that already carry its name. Renaming one renames it on its contacts. Deleting
  one keeps its contacts, unlinked, with the company name still on them.
- **Add from contacts** makes a company for every company name already typed on contacts and links them, so an
  existing account gets its companies in one click.
- Names are unique in an account (ignoring case). Everyone with Contacts sees the companies; adding, changing and
  deleting follow **Add / Edit / Delete contacts**.
- Database: `companies` (RLS, audit), `contacts.company_id` (foreign key within the account, set to empty when the
  company is deleted), migrations 0247/0248. The triggers `contact_company_sync` (on contacts) and
  `company_contacts_sync` (on companies) keep names and links in step.
- Billing details (GSTIN, PAN, state) can be typed in, or the contact can fill them in on a hosted form: see
  [PAYMENTS.md "Client billing details"](PAYMENTS.md#client-billing-details).
- MCP connector: `list_companies`, `get_company`, `create_company`, `update_company`, `link_contacts_to_company`,
  `create_companies_from_contacts`, `delete_company`; `list_contacts` shows `companyId`.

## Text-box list fields

A custom field of type **Text-box list** (Contacts → Custom fields → Add field) holds several short entries, such as
branches, children's names or extra addresses: up to 20 entries of up to 500 characters each.
- On a contact or deal it's a box with one entry per line; blank lines and repeats are dropped.
- CSV import, "Update contact field" in automations and the MCP connector accept one entry per line or entries
  separated by semicolons (`Anna Nagar; Adyar`).
- On forms it's a multi-line answer, one entry per line.
- It's shown, exported and filled into merge fields with commas (`Anna Nagar, Adyar`); filters "contains" and
  "empty" work on it.
- Stored as a JSON list in `contacts.custom_fields` (the `list` value of `custom_field_type`, migration 0380).

## Custom objects

**Contacts → Objects** lets an account keep its own kinds of records, like GoHighLevel's custom objects: Properties for
a real-estate client, Vehicles for a garage, Policies for an insurance agent. Each record has a name (called whatever
fits, e.g. "Address") and the object's own fields, and links to any number of contacts.

- **Objects (admins):** "New object" asks for the name (one and many), what each record is called and a description;
  then add fields with the same types as contact custom fields (text, number, money, dropdowns, yes / no, dates…).
  Fields can be renamed, reordered and removed (their values are hidden, not lost); a saved field keeps its type.
  Up to 20 objects per account and 50 fields per object. Deleting an object deletes its records.
- **Records:** each object's page lists its records (name search, the first three fields as columns, linked contacts).
  A record's page shows its values and contacts: edit it, link or unlink contacts, delete it. Adding, changing and
  deleting records follow **Add / Edit / Delete contacts**; everyone with Contacts sees them.
- **On a contact:** a "Records" card lists the records it's linked to and links another one. Links only show for
  contacts the person can see. Deleting a contact removes its links, not the records.
- **Deals and companies** (GoHighLevel's associations): a record's page also has **Deals** and **Companies** cards to
  link and unlink them; a company's page has a "Records" card, and a deal's panel on the Opportunities board has a
  "Records" section. A link to a deal shows only to people who can see that deal (Opportunities module and their deal
  scope); linking follows **Edit contacts**. Deleting a deal or company removes its links, not the records. A deal
  link opens the board with that deal open (`/opportunities?deal=<id>`).
- **Filter contacts** (the contacts list's Filters, saved in smart lists): **Custom object records** finds contacts with
  a linked record of an object, or without one, optionally only records whose name or a field is a value (any case;
  one of a multi-choice field's choices counts). Records follow the Contacts permissions.
- **Export CSV** on an object's page downloads its records (newest first, up to 10,000) with the columns Import CSV
  reads: the name, every field (plain numbers, dates as YYYY-MM-DD, choices joined with commas), **Contact email** and
  **Contact phone** of the first linked contact, then every linked contact's name and the date added.
- **Automations**: the "Custom object record added or changed" trigger starts a workflow for the contact when a record
  of the object is linked to them, or for every linked contact when a record's name or values change (optionally one
  field); steps can use `{{record.name}}`, `{{record.object}}` and `{{record.<field key>}}`. The "Create or update custom
  object record" step adds or changes a record for the contact from merge fields (docs/AUTOMATIONS-MCP.md).
- **Import CSV** on an object's page (people with **Add contacts**): one row per record, the first row naming the
  columns. The name goes under the object's name label (or "Name"), other columns match fields by label or key, and a
  **Contact email** / **Email** or **Contact phone** / **Phone** column links each record to that contact (the phone by
  its last 10 digits; the oldest contact when several match). Up to 1,000 rows per file. A row with a bad value (a word
  in a number field, a choice that isn't on the list, no name) is skipped and listed with its line; columns that match
  nothing are listed as left out. "Download a sample file" gives the header row.
- Database: `custom_objects` (fields kept as a list on the object), `custom_object_records` (values under each field's
  key), `custom_object_record_contacts`, `custom_object_record_deals`, `custom_object_record_companies`; all with RLS
  and audit, each tied to its account by composite foreign keys. Migrations 0251/0252 and 0822/0823 (deals and
  companies). Logic in `packages/core/src/custom-objects.ts` (`linkRecordTo`, `unlinkRecordFrom`,
  `linkedObjectRecords`, `importObjectRecords`). Tests: `packages/core/test/custom-objects.test.ts`,
  `custom-object-links.test.ts`, `packages/db/test/rls.test.ts` ("custom object links"), e2e `190-object-links.spec.ts`.
- MCP connector: `list_custom_objects`, `create_custom_object`, `set_custom_object_fields`, `delete_custom_object`,
  `list_object_records`, `get_object_record`, `create_object_record`, `update_object_record`,
  `link_object_record_contacts`, `link_object_record_to` (deals and companies), `import_object_records`,
  `delete_object_record`. Objects can be named by id or key (e.g. `property`).

## Import and export deals
Opportunities has **Import** and **Export** buttons next to the pipeline picker.

**Import** (`/s/<account>/opportunities/import`) takes a CSV with one deal per row, up to 20,000 rows, sent in batches
of 500.
- Columns are matched by their names, and each can be changed or skipped:
  - deal name, stage, status, value, currency and lost reason;
  - the contact's name (or first and last name), email, phone and company;
  - deal fields.
  - Pipeline, Owner, Created and Updated columns of an export are left out.
- Pick the pipeline the deals go into. The stage is matched by name, ignoring case. A row with no stage goes to the
  first stage. A stage the pipeline doesn't have is a problem row.
- Status: open (the default), won, lost or abandoned. Value can be written like `₹1,25,000`.
- The contact is found by email (any of theirs), then by phone. Matching uses the same digits, so `98100 11111` finds `+91 98100 11111`.
- If no contact is found, the row adds one, tagged as you choose, with source "Deal import". This needs the
  "Import contacts" permission and counts against the plan's contact limit. You can turn this off. A row without a
  deal name is named after the contact.
- Same deal again (same contact, same name, same pipeline), or, when the pipeline doesn't allow duplicate deals, any
  open deal of the contact there (see "Duplicate deals"): skip the row, or update the deal. An update changes the
  stage, status, value, currency and fields to what the file says; empty cells change nothing.
- Bad rows are listed with their row number and can be downloaded with the original columns. The other rows still import.
- Each deal is added the same way as one added by hand, so automations for new deals and status changes run.

**Export** downloads the deals shown on the board as a CSV (`/s/<account>/opportunities/export?pipeline=&status=`):
- the pipeline and status on screen;
- deal name, pipeline, stage, status, value, currency and lost reason;
- the contact's name, email, phone and company, and the owner;
- deal fields;
- created and updated days, in the account's time zone.

The file opens in Excel and Google Sheets and imports back. Rows carry contact details, so it needs the
"Export contacts" permission; without it the button is hidden and the link answers 403. It reads as the signed-in
person (RLS). Logic in `packages/core/src/opportunity-csv.ts`.

## Duplicate deals
Each pipeline has **Allow duplicate deals** (Edit pipeline), **off by default** (column
`pipelines.allow_duplicate_deals`, 0929). Off, a contact has at most one **open** deal in the pipeline; won, lost and
abandoned deals don't count, so a returning customer gets a new deal once the last one is closed.
- **Add deal** (and MCP `create_opportunity`) refuses a second one and names the deal the contact has ("This pipeline
  allows one open deal per contact, so open that one instead."), with **Open that deal** and no **Add anyway**
  (`DuplicateDealError.canAddAnyway`, code `duplicate_deal_only` from the action).
- The **Create deal** automation step (`app.workflow_create_opportunity`, 0930) updates the contact's newest open deal
  instead: it moves it forward to the step's stage (never back), and sets the step's value (or the value from the
  run, 0920) only when the deal has none. Its name and owner stay. A per-contact advisory lock stops two runs at once
  from both adding one. Forms, bookings and funnels reach deals through this step, **Move deal to stage** (which
  already reuses the contact's deal) or the website-leads function (which already skipped contacts with an open deal).
- **Import**: a row for a contact with an open deal updates that deal (or is skipped, as chosen) instead of adding
  another; won, lost and abandoned rows are still added.
- Setting a deal back to open (its panel, the list's bulk **Set status**, or editing it), or giving an open deal to
  another contact, is refused when that contact already has an open deal here (`assertOneOpenDeal`).
- Contacts **Add to pipeline** already skipped contacts with an open deal. Merging two contacts can still leave the
  kept contact with two open deals.
- Turning it **on** restores the earlier behaviour: a second open deal is added after **Add anyway** (MCP
  `allow_duplicate: true`), and the Create deal step adds a new deal every time.
- Turning it off doesn't merge or delete anything. Edit pipeline shows how many contacts have more than one open deal
  in the pipeline (`contactsWithDuplicateOpenDeals`), to tidy up by hand.

MCP: `set_pipeline_duplicate_deals` and `create_pipeline`'s `allow_duplicate_deals`; `list_pipelines` and every
pipeline reply carry `allowDuplicateDeals`.

## Contact drawer
On the deal board, a card's deal title, contact avatar and contact name are links (for people with the Contacts
module). Clicking one opens the contact in a drawer on the right, without leaving the board: email, phone, source, when they were added, tags, their
own custom fields, tracking (first and latest touch: source, campaign, ad set, ad, placement, landing and last page),
their latest form answers, appointments, payments and other deals (each only with that module), and notes. **Open
full contact page** goes to the record; Cmd / Ctrl-click (or middle-click) on one of them opens the contact page in
a new tab instead. The X, Esc or a click outside closes it. It's read only, read as the person (RLS): `contactPeek`
(`packages/core/src/contact-peek.ts`) via `contactPeekAction`. The card's white space opens the deal, as does the
**Open deal** button at the right of the card's footer (the one for the keyboard and screen readers). The card still
drags from anywhere; on phones the drawer is full width. Without the Contacts module the title is the deal's button,
as before.

## Deals list view
Opportunities has two views: **Board** (the kanban) and **List** (`?view=list`). The choice stays in the address when
you change the status or the pipeline. The list shows the same deals as the board, those of the pipeline and status
on screen, as a table: deal, contact (with email or phone), stage, value, owner, updated and created.
- **Search** matches words in the deal name, contact name, email, phone, company and owner. The count and total
  follow the search.
- **Sort**: click a column heading to sort by it; click again to reverse. The default is the latest update first.
- Clicking a deal opens it in the same panel as on the board.
- Rows show 100 at a time, with **Show more**.
- **Bulk bar**: tick deals, or tick the heading box for every deal the search shows, then:
  - **Move to stage** (a stage of this pipeline);
  - **Set status** (open, won, lost or abandoned). **Lost** asks why first (the account's past reasons are offered,
    or type a new one) and saves it on each deal. Deals that leave the status on screen leave the list;
  - **Assign owner**: someone on the account's team (its own members or agency-wide staff), or **No owner** to clear
    it. Deals that already have that owner are left alone;
  - **Tag contacts**: add a tag to, or remove it from, each deal's contact (a contact with several of the deals counts
    once). Needs permission to edit contacts; "Tag added" automations run as usual;
  - **Add to automation** (people who can edit automations): starts an active automation for each deal's contact,
    once per contact; contacts already in it are skipped;
  - **Delete**, after a confirmation.
- Up to 500 deals at a time. Changes run as the signed-in person (RLS), so deals they can't change or delete are
  refused. Automations for stage and status changes run as they do on the board. Logic in
  `bulkUpdateOpportunities` / `bulkDeleteOpportunities` (`packages/core/src/opportunities.ts`), `bulkAssignDealOwner` /
  `bulkTagDealContacts` / `bulkEnrollDealContacts` (`packages/core/src/deal-bulk.ts`).

## Deal filters
Like GoHighLevel's opportunity filters: **Filters** above the board and the list opens a row of filters that narrow
the deals on screen (the pipeline and status chosen):
- **Owner** (or **No owner**), the contact's **tag** (any case) and **source** (or **No source**), offered from the
  deals on screen;
- **Added**: any time, today, yesterday, this week, last 7 days, this month, last month, last 30 or 90 days, last year,
  or custom dates (docs/DATE-RANGES.md);
- **Value** from / to (₹, either end can be empty).

The stage totals, the count and total in the header and the list's bulk bar follow the filters ("Filters (2)" shows
how many are set; **Clear filters** removes them). They're kept while you stay on the page. The dates are in the address (`range=`, or
`from` and `to`), so the server loads only those deals, and the status, view, pipeline and **Export** links keep them.
Browser-safe logic for the others in `packages/core/src/deal-filter.ts`. MCP: `list_opportunities` with `added_range`,
or `added_from` and `added_to`.

## Lost reasons
Like GoHighLevel's lost reasons: when a deal is marked lost (its panel's "Why was it lost?" or the list's bulk
**Set status → Lost**), the reasons already used in the account are offered as suggestions, most used first, with the
same reason typed differently ("budget", " Budget ") counted once. A new reason can still be typed (up to 500
characters). They feed the "Deals closed" report's top lost reasons (docs/REPORTING.md). `listLostReasons`
(`packages/core/src/opportunities.ts`), as the signed-in person (RLS).

## Deal history
The deal window (click a card on the board) has a **History** section under the deal's fields, newest first: when the
deal was added (pipeline and stage), each stage or pipeline move, and each change of **value**, **owner** and
**status** (Open, Won, Lost, Abandoned), with the time and who made it ("Automatic" for automations, imports, forms
and the AI connector without a person). Stage moves come from `deal_stage_moves` (docs/REPORTING.md); the other
changes from `deal_changes`, written by the `app.opportunity_change` trigger (migration 0972) on every update of
`value`, `owner_user_id` or `status`, however it was made. Nobody writes either table by hand; both are read as the
person with the Opportunities module (RLS, the deal's own data scope) and go with the deal when it's deleted
(audited). `dealHistory` in `packages/core/src/deal-history.ts`; the app's `dealHistoryAction`; MCP:
`get_deal_history`. The contact's **Activity** shows the same moves and changes as "Deal moved: …", "Deal updated:
…", "Deal lost: …" and "Deal reopened: …" (won stays "Deal won").
