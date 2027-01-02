---
title: Contacts
summary: Your list of people. Add, import, search, filter and export contacts, save smart lists, act on many contacts at once, manage tags and custom fields, merge duplicates, and work with each contact's notes, tasks, calls, lead score and Do not disturb.
area: contacts
position: 30
---

**Contacts** is the list of everyone the business deals with: leads, customers, students and patients. Every message, booking, deal, order and form submission is tied to a contact. Open it from **Contacts** in the sidebar.

At the top of the page are **Manual actions** (when there are any), **Import** and **Add contact**. **More** holds everything else in this module: **Companies**, **Objects** and **Tasks**, then **Duplicates**, **Tags** and **Custom fields**, and **Export**. Companies and Objects have their own article: [Companies and custom objects](/help/companies-and-custom-objects).

## Who can use it

- The account's plan must include the **Contacts** module, and you need the **Open contacts** permission.
- **Add contacts** lets you add them, **Edit contacts** lets you change them (and save smart lists, change owners, update fields in bulk, set Do not disturb). **Import contacts** covers importing.
- **Merge** and **Duplicates** need both **Edit contacts** and **Delete contacts**.
- **Delete**, **Tags**, **Custom fields** and **Send broadcast** are for admins of the account (people who can change its settings).
- What you see also depends on your **records** setting. With "Only records assigned to them", you see only contacts you own or are assigned to (and their deals, conversations and appointments).

## Add a contact

1. Click **Add contact**.
2. Fill in what you know. A **First name**, **Last name**, **Email** or **Phone** is enough to start. You can also add **Company**, **Tags** (comma separated, for example `lead, webinar`), **Source** (for example `Meta ads`) and any custom fields the account has.
3. Click **Add contact**. You see "Contact added."

Good to know:

- A phone number or an email belongs to one contact in an account. It doesn't matter how the number is written: `98100 00001`, `098100 00001` and `+91 98100 00001` are the same.
- If someone already has the number or email, you see "[Name] already has this phone number." with two choices. **Open contact** takes you to them. **Merge** adds what you typed to that contact; nothing they already have is replaced.
- The same happens when you change a **Phone** or **Email** on a contact's page. There, **Merge** turns the two contacts into one.
- When someone fills a form, books or buys with a number you already have, it goes to that contact. If they used a new email, it's saved under **Other emails** on the contact's page. Their main email stays the same.
- Whoever adds a contact becomes its owner by default.

## Find contacts

### Search

Type in **Search name, email, phone or company** above the table. The list updates as you type.

### Filters

Click **Filters** to open **Filter contacts**. A contact must match every filter you set. Then click **Show contacts**. **Clear all** empties the dialog; **Clear filters** on the page goes back to all contacts.

You can filter by:

- **Has all of these tags**, **Has any of these tags**, **Has none of these tags** (up to 20 each, any case).
- **Added in the last** N days, **Added from** and **Added until** a date.
- **Source** and **Owner** (a person on the team, or **No owner**).
- **Has email**, **No email**, **Has phone**, **No phone**.
- **Can get marketing email**: has an email, hasn't unsubscribed, and no bounce or spam complaint.
- **Do not disturb: email** and **Do not disturb: WhatsApp**.
- **Deals** (if you can open Opportunities): **Has a deal** or **Has no deal**, optionally in one pipeline, at one stage, with one status (open, won, lost, abandoned). Example: "has an open deal in Sales › Booked".
- **Custom object records**: has (or has no) linked record of an object, optionally with a name or field value.
- **Lead score**: more than, less than, or is a number.
- **Lifecycle stage**: Lead, Prospect, Customer or Past customer (tick any). See "Lifecycle stage" below.
- **Field conditions** (up to 10, **Add a condition**): first name, last name, email, phone, company, source or any custom field, including tracking fields like UTM source and campaign. Conditions are **is**, **is not**, **contains**, **is empty**, **is not empty**. Date and time fields also have **is before** and **is after**; number and money fields have **is more than** and **is less than**.

Active filters show as chips under the search box. The filter is part of the page address, so you can bookmark a filtered list or send the link to a teammate.

There's also a **tag** dropdown next to Filters for quickly showing one tag.

### Find with AI

At the top of **Filters**, describe who you want in plain words, for example "VIP leads from Instagram in the last 30 days without a deal", then click **Find with AI** (or press Enter). The filters fill in for you to check, change and apply. Nothing is applied until you click **Show contacts**.

- It uses the account's own AI key (set by an admin under **Settings** › **AI**) and counts as one AI request on the plan.
- The AI sees the account's tags, fields, team members and pipelines, never the contacts themselves.
- Tags that don't exist are left out and named under the box.

### Sort and columns

- Click a column heading to sort by it; click again to reverse.
- Click **Columns** to choose which columns show and their order (up to 12; the name always comes first), then **Save columns**. Your choice is saved for you in this browser.
- The table shows one page at a time; use the previous and next buttons at the bottom.

## Smart lists

A smart list is a saved filter shown as a tab above the table, with a live count. Contacts join and leave the list by themselves as their tags, fields and details change.

To save one:

1. Set a search or filters.
2. Click **Save as smart list**, type a **List name** (for example "Hot leads this week") and click **Save list**.

To change one, open its tab and change the filters. The tab shows **• edited**. Then click **Save filters to this list** to replace its filters, or **Save as new list** to keep both. **Clear filters** goes back to the list's own filters. Use **Rename** or **Delete list** to tidy up ("Only the saved filters are deleted. The contacts stay.").

- Everyone on the account's team who can open Contacts sees the lists. Saving and changing them needs **Edit contacts**.
- Up to 50 lists per account. Names must be different ("There's already a list with that name.").
- **All contacts** is always the first tab.

## Act on many contacts at once

Tick contacts in the table (or the header box for the whole page). A bar appears with the number selected and these actions (you see only the ones you're allowed to use):

| Action | What it does |
| --- | --- |
| **Add tag** / **Remove tag** | Adds or removes one tag. Tags can start automations |
| **Assign owner** | Sets the owner to a team member, or **No owner (clear it)** |
| **Update field** | Sets **Company**, **Source** or a custom field to one value, or tick **Clear this field instead**. Only contacts whose value actually changes are updated |
| **Add to automation** | Starts an active automation for each contact at its first step. Contacts already in it are skipped. Needs **Edit automations** |
| **Add to pipeline** | Pick a **Pipeline · Stage**: each contact gets a new open deal there, worth 0. Contacts that already have an open deal in that pipeline are skipped. Needs **Add deals** |
| **Do not disturb** | Turn it on or off for email, WhatsApp or both. Each change leaves a note on the contact |
| **Send broadcast** | Makes a draft broadcast for exactly these contacts (up to 5,000), then opens it so you write the email or pick a WhatsApp template. Click **Write the message**. Admins only |
| **Ask for a review** | Sends review requests (up to 200 at a time). Needs Reputation and **Send review requests** |
| **Merge** | Shown for 2 to 10 contacts: pick the one to keep and the rest merge into it |
| **Export** | Downloads the ticked contacts as a CSV |
| **Delete** | Deletes them with their notes and deals. Admins only. "This can't be undone." |

With the whole page ticked, **Select all matching** applies the action to every contact that matches the search and filters, up to 5,000 at a time ("That's more than 5,000 contacts. Narrow the filters and try again.").

## Import contacts from a CSV

1. Click **Import**.
2. Drop a CSV file on the box, or click to choose one. From Excel or Google Sheets, save as CSV first. **Download a sample file** gives you a template.
3. Each column is matched to a contact field by its name. Change any match, or choose **Don't import** for a column. You must match at least a name, email or phone column.
4. Under **When an email or phone number already exists**, choose **Update the contact** (fill in new details and add tags; never erases existing data) or **Skip that row** (keep the existing contact as it is).
5. Optional: **Tag everyone in this import**, so you can find, follow up with or undo the batch later.
6. Click **Import [N] rows**. Keep the page open until it finishes.

When it's done, **Import finished** shows how many were added, updated and skipped. Rows with problems are listed with their row number; **Download problem rows** gives you a file to fix and import again. **View imported contacts** opens the list (filtered by your import tag if you set one).

Limits: up to 20,000 rows and 5 MB per file. Read-only tracking fields can't be imported.

### Fix phone number formats

Admins see **Fix phone number formats** on the Import page. Numbers saved without a country code (like 98765 43210) are changed to +91 98765 43210 so WhatsApp works. Numbers that already start with + keep their digits; only spaces and dashes are removed. Click **Check first** to see what would change, then **Fix numbers**.

## Export contacts

Open **More** › **Export** at the top of the page to download every contact the list currently shows (with your search and filters) as a CSV. Columns: First name, Last name, Email, Phone, Company, Tags, Source, every custom field, and the date added (in the account's time zone). The file opens correctly in Excel and Google Sheets. To export only some contacts, tick them and use **Export** in the selection bar.

## A contact's page

Click a contact to open their page. It has a header across the top, then three columns: **About** on the left, the composer and timeline in the middle, and everything linked to them on the right.

**Going through a list**: open a contact from the contacts list (a smart list, a search or filters) and the top of the page shows where you are, for example "3 of 128 in Hot leads", with up and down arrows for the previous and next contact. **‹ Contacts** takes you back to that same list, filters and page included. Opened from a link instead, the page has no arrows and ‹ Contacts goes to all contacts.

**Keyboard shortcuts** (on a computer, when you're not typing in a field): **J** next contact, **K** previous, **N** note, **T** task, **C** log a call, **M** message, **/** search fields, **G** then **L** back to the list, **Esc** to leave the composer, and **?** for the list of shortcuts.

**The header** shows their name, lifecycle stage and lead score, job title, company and city (only when the contact gave it: a City or Town field, filled in by you, an import or a form they sent; it's never guessed from their internet connection), email and phone (each with a copy button), when they were last contacted, where they came from and when they were added. Under that are their tags (**+ Tag** adds one, × removes it) and chips such as **Messages blocked**, **DND: Email** or **WhatsApp group on** (with **Turn off**). **Owner** on the right sets who the contact belongs to.

The buttons: **Message** opens their conversation; **Call**, **Email**, **WhatsApp**, **Note** and **Task** open that tab in the composer below; **Book** books an appointment. **⋯** has **Block messages** (or **Unblock messages**), **Merge duplicates**, **Export as CSV**, **Copy link** and **Delete contact** (admins). If **Email** or **WhatsApp** is faded, point at it (or click it) to see why, for example "No WhatsApp number is connected. Connect one under Conversations → Channels.", no email or phone saved on the contact, or Do not disturb on.

**At a glance**, under the header: lifetime value, open deals, the next appointment, open tasks (overdue in red), course progress and payments (amber when a charge failed). Cells for modules you can't see aren't shown.

**About** (left):

- **Search fields** finds a field by name or value; **Hide empty fields** hides the ones with nothing in them.
- **Contact info** and **Lead & source**: click a field, change it and press Enter or click away. It saves by itself ("✓ Auto-saved"), and the message that says so has **Undo**. Esc puts the old value back.
- **Lead score**: a whole number that goes up as they show interest. Set it by hand here, or let scoring rules (Automations › Lead scoring) and the **Change lead score** automation step change it. Raising it can start **Lead score reached** automations.
- **Messaging preferences**: a **Do not disturb** switch for **Email** and for **WhatsApp**. Nothing is sent on a channel that's on: your messages, automations, broadcasts, reminders and confirmations alike. A reply of STOP (or UNSUBSCRIBE, OPT OUT) turns it on by itself; START or UNSTOP turns it off. Each change leaves a note. A blocked contact shows **Unblock contact** here.
- Your **custom field** groups, then **Other details**. Form answers are here too: each form saves its questions in a group named after the form (or in **Qualifying details**). The first group with something in it starts open; click a group's name to open or close it. These save by themselves too: a list, tick box or date as soon as you change it, a typed answer when you press Enter or click away. The message that says so has **Undo**.
- **Billing details**: their billing name, GSTIN and address for proposals and invoices, with **Request billing details** to send them a form.
- **Tracking details** (closed at first): where they came from. **Lead & source** shows a one-line **First touch** and **Latest touch**; **View all UTMs** opens the group with everything in it. There, **First touch** and **Latest touch** each list Source, Medium, Campaign, Ad set, Ad, Campaign ID, Ad set ID, Ad ID and Placement (a dash when Meta didn't send one, so you can see what's missing from your ad's URL parameters), then the page they landed on and the site that sent them, with a date. Click ids, visitor ids, the browser (user agent), IP address and any other UTMs are under **Show technical details**; what the cards already show isn't repeated there. On a phone each of those shows as a label with its value underneath. These fields are filled in by tracking and can't be edited.

The page remembers which sections you opened.

**The middle**:

- **Catch-up**: **Summarise with AI** writes 3 to 6 short lines on where things stand and one suggested next step, from the messages, notes, deals, bookings and orders you can see. It uses the account's AI key. **Save as note** keeps it; the refresh button writes a new one. Nothing is sent to the contact.
- **The composer**, with tabs **Note**, **WhatsApp**, **Email**, **Log call**, **Task** and **Meeting**. **Log call** records a call made on your own phone: outgoing or incoming, **How it went** (Connected, No answer, Left a voicemail, Busy, Wrong number), **Minutes (optional)**, **When** and **Notes**. Only the person who logged a call, or an admin, can delete it.
- **The timeline**: everything that happened, newest first and grouped by day: messages, calls, notes, tasks, appointments, deals, payments, form submissions and automations. The chips (with counts) show one kind; admins also get **Changes**, every change to the contact, its notes and tasks. **Load older activity** shows more. Click a **Form submitted** item to see every question and answer just as they were sent, with **Open submission** for the full page; the **Forms** chip shows only submissions. Pin a note to keep it in the yellow **Pinned** card at the top ("Prefers WhatsApp").

**The right column** has a card for each thing linked to them: **Deals** (with a bar showing the stage; **+** adds a deal), **Appointments** (**+** books one; past ones are folded), **Tasks**, **Courses & communities** (with progress; **Give course**, **Add to community**), **Payments** (what they've spent; a failed charge has **Send link** to email them the pay link again), **Automations** (see below), **Proposals & invoices**, **Files** (see below), **Reviews** and **Linked records & company**. Click a card's name to fold it. You only see the cards for modules you can use.

**Automations** (right column) shows the automations the contact is in. Running ones come first, with the next step and when it happens, for example "Step 2 of 4: Send WhatsApp template · 16 Dec, 10:00 am". **Paused** means the automation is switched off; the contact waits there until it's on again. Below are the last 10 that ended: **Finished**, **Failed** (with the reason) or **Stopped**. Click a name to open the automation.

- **Add** starts an automation for this contact at its first step. Only automations that are switched on, and that the contact isn't already in, are listed. You need permission to edit automations.
- **Stop** (admins) ends a running automation for this contact. Steps not done yet won't run, and you can add them again later.

**Files** (right column) keeps documents on the contact: contracts, IDs, briefs, photos. Click **Upload**, or drop files on the card, to add up to 10 at a time, up to 20 GB each. Almost any kind of file is fine; programs, installers and Office files with macros aren't (see [Library](/help/library)). Click a name to open it (images, PDFs, videos and recordings open in a new tab, other files download), **Download** to save it, and **Remove** to delete it for good. Everyone with Contacts can see them; adding and removing need permission to edit contacts.

**On a phone** the page has four tabs, **Activity**, **Details**, **Overview** and **Recordings**, and a bar along the bottom with **Message**, **Call**, **WhatsApp**, **Note** and **More** (**More** has **Send an email**, booking, tasks, logging a call, blocking and deleting).

### Call Recordings

Click **Call Recordings** next to **Activity** (on a phone, **Recordings**) for the Google Meet calls recorded with this contact.

- Each call is one row with its title, date, length and status. Click the row to open it, and again to close it. Several can be open at once.
- Inside are the participants, the player, the summary, action items, key decisions and who said what. Click a time to jump there. If a call wasn't recorded, the reason is there too.
- The search box looks through titles, people and transcripts. **Find in this transcript** looks in one call.
- **Record a meeting**: paste a Google Meet link and send the notetaker now, or pick a time. Someone in the call has to press **Admit**.
- **Stop recording** ends it early and keeps what was recorded. **Delete** (in **⋯**) removes the recording and its transcript for good.

To record every booking, turn on **Auto-record meetings** on the calendar (see [Calendars](/help/calendars)). Tell people they're being recorded.

### Lifecycle stage

Next to the contact's name is their **lifecycle stage**. It's set automatically from payments and deals, so there's nothing to edit:

- **Customer**: paid you (an order, or a payment on an invoice) or won a deal in the last 12 months.
- **Past customer**: paid or won a deal before, but not in the last 12 months.
- **Prospect**: has an open deal.
- **Lead**: everyone else.

Hover over it (or tab to it) to see why, for example "Customer: paid ₹2,499 on 3 Dec 2026". Refunded and ₹0 orders don't count. In the contacts list, filter by it with **Filters › Lifecycle stage** or show it as a column with **Columns › Lifecycle stage**.

Deleting a contact deletes their deals, notes, tasks and conversations for good. Their active automation runs stop. Orders, bookings and form submissions stay.

## Tasks

**Tasks** (top of the Contacts page) lists every task in the account. Choose **Which tasks** (All open, Overdue, Due today, Upcoming, No due date, Done) and **Whose tasks** (**Mine**, **Everyone**, **Unassigned**). Up to 200 show at once.

- Due times are in the account's time zone.
- The person a task is given to must be on the account's team ("Pick someone on this account's team.").
- **Repeating tasks**: set **Repeat** (Every day, week, 2 weeks, month, 3 months, 6 months or year). A repeating task needs a due time. When you mark it done, the next one is added automatically. To stop it, set **Repeat** to **Doesn't repeat** before finishing it.
- You see tasks on contacts you can see, plus every task given to you.

## Manual actions

When an automation has a **Manual action** step, the calls, WhatsApp messages and emails it asks the team to do by hand appear under **Manual actions** (the button shows a count). Each automation waits until its action is marked **Done** or **Skipped**, with an optional note, then carries on. You can also hand an action to someone or leave it open to anyone. Filter with **Which actions** and **Whose actions**. See [Automations](/help/automations).

## Tags

Admins can open **More** › **Tags** to see every tag with how many contacts have it. Click **New tag** to add a tag before anyone has it, so you can pick it in automations, forms and smart lists straight away. Pick a tag to see what uses it (automations, smart lists, unsent broadcasts, forms, calendars, products, webinars), then:

- **Rename**: changes it on every contact and everywhere it's used. Use the name of another tag to merge the two.
- **Delete tag**: removes it from every contact and from the list. Things that use it keep the tag until you change them.

Renaming or deleting doesn't count as a tag being added or removed, so no automation starts because of it.

## Custom fields

Admins can open **Custom fields** to add the details this business tracks, like budget, lead stage or renewal date. Use the **Contacts** and **Deals** switch at the top to choose whose fields you're editing, and the **Fields** and **Groups** tabs.

To add a field:

1. Click **Add field**.
2. Enter the **Field name**, pick the **Type** and, for choice fields, the choices (one per line). Optionally a **Placeholder** and a **Group**.
3. Save. "It appears on every contact in this account and can be filled in by import."

Field types: Single line text, Multi-line text, Text-box list (up to 20 short entries), Email, Phone, Link (URL), Number, Money (₹), Dropdown (one choice), Checkboxes (many choices), Radio buttons, Yes / no, Date, Time, Date and time.

- Each field gets a key you can use in messages as `{{contact.<key>}}`.
- "The type can't be changed once the field has values."
- Deleting a field removes its values from every contact. "This can't be undone."
- **Groups** are headings on the contact page that related fields show under. Deleting a group moves its fields to **Ungrouped**; no values are lost.
- Fields marked **System** are made by the app (for example tracking fields) and are read-only.

## Duplicates

**Duplicates** lists groups of contacts that came in twice: the same phone number (the last 10 digits, so `+91 98100 00001` and `9810000001` match) or the same full name, up to 100 groups. In each group, pick the **Contact to keep** and click **Merge**.

When contacts merge, everything moves to the kept contact: notes, deals, appointments, orders, form submissions, conversations, course access, automations and more. Blank details on the kept contact are filled from the other one, tags are combined, and the earlier "added" date is kept. A note records the merge. Tags gained in a merge don't start "Tag added" automations again.

## How it connects

- **Automations** can start when a contact is created or changed, a tag is added or removed, a task is added, completed or due, a note is added, Do not disturb changes, or a lead score is reached. Steps can add tags, update fields, assign owners, add notes and tasks, change the lead score and more. See [Automations](/help/automations).
- **Forms**, **calendars**, **payments**, **webinars** and **website chat** add and update contacts automatically. See [Forms](/help/forms) and [Calendars](/help/calendars).
- **Merge fields** like `{{contact.first_name}}` and custom field keys fill in messages, emails and pages. See [Custom values](/help/custom-values).
- Deals live in [Opportunities](/help/opportunities); conversations in [Conversations](/help/conversations); bulk emails in [Broadcasts](/help/broadcasts).

## Use it from AI apps (MCP)

- `search_contacts`: find contacts by name, email or phone, by tag, by lifecycle stage (`stages`), or by field conditions. Each result has its `lifecycleStage`.
- `export_csv` with `kind: "contacts"`: the same CSV as **Export** (every custom field as a column), for a search, a tag, a smart list or ticked `contact_ids`. Needs Export contacts. Big exports come in slices of up to 5,000 rows.
- `get_contact`: a contact's details, notes and deals, `lifecycle` (their stage and why) and `touches` (first and latest touch: source, campaign, ad, page and date).
- `import_contacts`: import rows from a spreadsheet (up to 500 per call), skipping or updating contacts with the same email or phone number.
- `fix_contact_phones`: preview or fix phone numbers saved without a country code (admins).
- `create_contact`, `update_contact`, `delete_contact`: add, change or delete a contact.
- `tag_contacts`, `list_tags`: add or remove tags; list tags with counts.
- `create_tag`, `update_tag`, `delete_tag`, `get_tag_uses`: add a tag before anyone has it, rename it everywhere, delete it, and see what uses it.
- `add_contact_note`, `pin_contact_note`: add a note; pin or unpin one.
- `get_contact_activity`: the contact's timeline (filter by kind, page back with `before`), with counts per kind.
- `list_contact_automations`: the automations a contact is in, with each one's next step, and the ones you can add them to.
- `log_contact_call`, `list_contact_calls`: log calls and read the call log.
- `list_contact_files`, `get_contact_file`, `upload_contact_file`, `delete_contact_file`: the contact's files (a link to one lasts 10 minutes).
- `set_contact_dnd`: turn Do not disturb on or off.
- `list_custom_fields`, `create_custom_field`: read and add custom fields.
- `list_tasks`, `create_task`, `update_task`, `delete_task`: work with tasks.
- `list_account_people`: team members (for owners and task assignees).
- `list_manual_actions`, `finish_manual_action`: the Manual actions queue.
- `get_contact_billing`, `request_billing_details`: billing details.
- Bulk actions, on ticked contacts (`contact_ids`, up to 5,000) or every contact with a `tag` and / or in a `smart_list_id`: `bulk_set_contact_owner`, `bulk_set_contact_field`, `bulk_set_contact_dnd`, `bulk_add_contacts_to_pipeline`, `bulk_delete_contacts` (admins) and `create_broadcast_for_contacts` (a draft broadcast to write and send). Adding tags and starting an automation are `tag_contacts` and `add_contacts_to_automation`.

## Troubleshooting

- **"Add at least a name, email or phone"**: fill in one of those before saving.
- **"[Name] already has this phone number."** (or email): click **Open contact** to see them, or **Merge** to make them one.
- **"Only admins can delete contacts."**: ask an admin of the account to delete it, or to change your access.
- **"Only admins can change custom fields."**: custom fields and tags are for admins.
- **"Turn the automation on first."**: **Add to automation** only lists active automations. Turn the automation on under Automations.
- **"You need "Edit contacts" to save smart lists."**: ask an admin for the Edit contacts permission.
- **"Add a search or filter first."**: a smart list needs at least one filter.
- **"That file is larger than 5 MB. Split it into smaller files."** or too many rows: split the CSV (up to 20,000 rows each).
- **Find with AI or AI summary asks for an admin**: the account has no AI key yet. An admin adds one under **Settings → AI** (or your agency adds one for all its client accounts).
- **"The notetaker is off for this account"**: your agency can turn it on. Recordings already made stay.
- **"The notetaker isn't set up yet"** or **offline**: your agency has to set it up. Meetings you plan now are recorded if it's running by then.
- **"Nobody let the notetaker in."**: press **Admit** in Google Meet when it asks to join.
- **"Google blocked the notetaker from joining"**: Google said no, not someone in the meeting. Open **What the notetaker saw** and send it to your agency.
- **I can't see a contact a colleague sees**: your records setting may be "Only records assigned to them". Ask an admin to assign the contact to you or change your access.
