---
title: Automations
summary: Build workflows that start on a trigger (a form, a booking, a payment, a tag, a webhook and many more) and then send emails and WhatsApp messages, wait, branch, update contacts and deals, and stop when the contact reaches a goal.
area: automations
position: 150
---

Automations (also called workflows) follow up for you. Each one has a **trigger** ("When this happens") and a list of **steps** that run for each contact who enters: send messages, wait, tag, create deals, branch with If / else and much more. Open **Automations** in the left menu.

The Automations page lists every workflow with its **Trigger**, **Status** (**On**, **Paused** or **Draft**), how many contacts are **In progress** and how many **Completed**. The header also has **Trigger links**, **Lead scoring**, **Build with AI** and **New workflow**.

## Who can use it

- The account's plan must include the **Automations** module, and you need access to it ("Open automations").
- Building, editing, turning automations on or off and testing are for admins: the account's owner and admins, and your agency's team. Others can open a workflow and see its activity but can't change it.
- Deleting also needs **Delete automations** (account owners and admins have it; your agency can give or take it on Roles). Without it, **Delete** doesn't appear.
- The "Delete contact" step can only be saved by people who can delete contacts.
- **Build with AI** and the "Ask AI" step use the account's own AI key (Settings → AI).

## Create a workflow

1. Click **New workflow**.
2. Enter a **Name** (for example "New lead follow-up"). It goes in the folder you have open (open a folder first to create it there).
3. Under **Start from**, keep **A blank workflow** or pick a recipe (see below).
4. Click **Create**. The builder opens.
5. In **When this happens**, choose the **Trigger** and its options (which form, calendar, product, tag and so on; leaving a list empty means "any").
6. Click **Add step** and choose a step. Repeat. Use the arrows to reorder and the step's controls to remove it.
7. Optionally set **Stop early when…** and **Time window** (below).
8. Click **Save**, then **Turn on** when you're ready.

New workflows are drafts: nothing runs until you click **Turn on**. **Pause** stops new contacts from entering; contacts already in it wait until you turn it back on.

### Recipes

**Start from** offers ready-made workflows you then adjust:

- **New lead follow-up**: when someone fills in a form, a welcome email, an alert to the team, and a call task the next day.
- **Review after an appointment**: when an appointment is marked as showed, wait two hours, then ask for a review by email.
- **Thank you after a purchase**: a thank-you email, a check-in after 3 days and a review request a week later.
- **Abandoned checkout**: two reminders to people who filled in their details but didn't pay, stopping once they pay.
- **Missed appointment**: an email to book again and a follow-up task after a no-show.
- **Failed subscription payment**: an email to the customer and an alert to the team.
- **Course completed**: a congratulations email, then a review request two days later.
- **Visited the sales page**: a nudge an hour after a known contact opens a page, unless they buy.

A recipe fills in the trigger, steps and when to stop, and stays a draft. Pick the form, product or page and check the emails before turning it on.

### Build with AI

1. Click **Build with AI**.
2. Under **What should it do?**, describe what starts it and what should happen, for example: "When someone fills in the free consultation form, send a WhatsApp welcome straight away, an email the next day, and if they haven't booked after 3 days, create a task to call them."
3. Click **Build it**. It goes in the folder you have open.

Your AI writes it as a draft using your own forms, calendars, products, pages and pipelines. It opens with a "Built with AI as a draft" note: check the trigger and every message, fill in anything in [square brackets], then turn it on. It counts as one AI request (two if the first answer needed fixing). For safety, AI-built workflows never include steps that delete data, call outside services or need people or other workflows picked (delete contact, webhooks, Meta events, start / end another automation, assign owner, go to step), or the inbound webhook trigger. Add those yourself.

## Triggers

Choose one trigger per workflow. Available triggers:

**Forms and pages**
- Form submitted (one or several forms, or any)
- Started a form (first step saved), for multi-step forms with "Save the lead after the first step"
- Website form submitted (HTML pages)
- Visited a page: a known contact opens a published page (at most once a day per page). Only people who have filled in a form, booked or bought from that browser are known.
- Clicked a trigger link

**Appointments**
- Appointment booked
- Appointment marked no-show
- Appointment completed (call done)
- Appointment cancelled
- Appointment rescheduled (moved to another time), including moves in a connected Google or Outlook calendar

**Payments and documents**
- Payment received
- Checkout abandoned (details filled in, not paid), after 10 to 10,080 minutes
- Payment refunded in full
- Subscription or instalment renewed
- Subscription payment failed
- Subscription ended (cancelled or all instalments paid)
- Free trial started
- Subscription plan changed (to this plan)
- Proposal, estimate, contract or invoice accepted, signed, paid…
- Invoice overdue (unpaid X days after its due date)

**Courses and community**
- Course module completed, Lesson completed, Course completed (every lesson done), Course started (opened for the first time)
- Quiz submitted (passed or failed), Assignment handed in, Assignment reviewed (approved or changes asked)
- Course access granted, Course access removed
- Community access granted, Community access removed
- Signed in to the student portal
- Member inactive for X days (no portal visits, lessons or videos), Watched X% of a lesson's video, Reached a community level

**Contacts and tasks**
- Contact created
- Contact changed (a field got a new value)
- Tag added, Tag removed
- Note added (by a team member), optionally only notes containing a word
- Task added (by a team member), Task completed, Task due (X minutes before, or when it's due)
- Do not disturb turned on or off
- Lead score reached
- Date reminder (birthday, renewal…), from a Date contact field
- Custom object record added or changed

**Deals**
- Deal moved to a stage (or created in it)
- Deal won, lost or abandoned (status changed)
- Deal stuck in a stage (no changes for X days, 1 to 365)

**Messages and email**
- Customer replied (email or WhatsApp), optionally only messages containing a keyword, or that are exactly a keyword (for keyword auto-replies like "send YES")
- Message in a WhatsApp group (QR): someone wrote in a group you turned on under Conversations → Channels → Groups. The group is the contact, so "Send WhatsApp message" steps (WhatsApp (QR)) post back in the group
- Email event (opened, clicked, bounced, spam, unsubscribed), for emails sent with built-in email. You can narrow it to a broadcast, one automation (or one of its emails) or a template.

**Webinars**
- Registered for a webinar, Attended a webinar, Missed a webinar (no-show), Clicked a webinar offer
- Watched a webinar for X minutes, Stayed to the webinar pitch, Left a webinar before the pitch

**Social (Facebook / Instagram)**
- New Facebook / Instagram comment, Comment with a keyword, New Facebook / Instagram DM, Instagram story reply or mention. These need a connected account in [Social planner](/help/social-planner).

**Reputation**
- Rated us in a review request (stars), Clicked through to the review site

**Other**
- Scheduler (every day, week or month at a set time), for every contact with chosen tags (or every contact), in the account's time zone
- Inbound webhook (Zapier, Make, Pabbly, your website…), see below

Contacts from forms, bookings, checkouts, webinars and messages are matched by email, then by phone (the last 10 digits).

## Steps

Click **Add step** to add any of these. Inside an If / else branch you can add steps too (one level of branching).

**Waiting**
- **Wait**: 1 to 365 minutes, hours or days.
- **Wait until event time**: before, after or on the day of their webinar session, their appointment, the funnel's event time, a date in a custom value or a fixed date. **On the day of** a fixed date waits until the time you set on that date. **If that time has already passed**: skip just this wait, or skip this wait and the messages after it. In a workflow started by a booking, it waits for that booking: if the booking moves, the wait moves with it; if it's cancelled, the run ends.
- **Wait until they reply, book, pay… (or time runs out)**: carries on as soon as they reply, book, pay, get a tag, or open / click an email from this workflow, or when the time runs out.
- **Wait for a time window**: only carries on inside chosen days and hours (for example weekdays 9:00 to 18:00).
- **Drip (let contacts through in batches)**: at most a number of contacts every few minutes, hours or days.

**Messages**
- **Send email**: plain text, a designed email (**Design email…**), an email template or custom HTML, with a preview line. Sent with the account's email service; your postal address and an unsubscribe link are added. **Insert field** adds a merge field where you were typing (in the email, the subject or a block of the designer): first name, email, phone, the booking's date and time, its Meet / Zoom link, your business name, custom fields and custom values.
- **Send WhatsApp message**: through a QR-linked number (free text, any time) or the WhatsApp API (an approved template any time, or free text within 24 hours of the contact's last message). With several QR numbers you can choose which one sends.
- **Send WhatsApp template**: the older form of the API template step.
- **Notify team**: tells your team about the contact, with a link to the contact page. Under **Send to**, tick any mix of: the account's admins, the appointment's host (the assigned closer, round robin included), the contact's owner, chosen team members, typed email addresses and typed WhatsApp numbers. **Send by** is Email, WhatsApp or both. The admins, the contact's owner and a calendar's host are told only if they're on this account's team, so to tell someone at your agency, add them under chosen team members or type their address. Each person gets one message, even if they fit more than one box. **Include the lead's details** adds the lead's name, email, phone, the appointment and their form answers. In the subject and message you can use `{{recipient.first_name}}` (the team member it goes to, so "Hi {{recipient.first_name}}," greets each person by name), `{{lead.details}}`, `{{lead.link}}`, `{{appointment.date}}`, `{{appointment.time}}`, `{{appointment.calendar_name}}`, `{{appointment.host_name}}`, `{{appointment.meeting_link}}`, `{{appointment.cancel_reason}}`, `{{form.name}}` and `{{form.answers}}`. Appointment times are shown in the host's own time zone (set under **My profile**), else the calendar's, else the account's. Anyone without an email address (or, for WhatsApp, a phone number) is skipped and named in the run log. See [Notify your team on WhatsApp](#notify-your-team-on-whatsapp).
- **Ask for a review**: sends a review request by email or WhatsApp.
- **Reply to the comment**, **Private reply to the commenter (DM)**, **Send a Facebook / Instagram DM**: for social triggers.

**Contacts**
- **Add tag**, **Remove tag**
- **Update contact field**: merge fields work; the value is checked against the field's type. Email and phone can't be changed here.
- **Math operation (number field)**: add, subtract, multiply or divide a number field.
- **Formatter (text, number, date)**: change case, trim, replace, format numbers, currency or dates, or add days to a date. The result is `{{formatter.result}}`.
- **Change lead score**: add, take away or set points.
- **Assign owner** (with several people, whoever owns the fewest contacts), **Remove owner**
- **Set Do not disturb**: on or off for email and / or WhatsApp.
- **Add note**, **Create task** (with a due time and who it's for)
- **Manual action (call, WhatsApp, email): wait for the team**: adds a to-do under Contacts → Manual actions and waits until someone marks it done or skips it.
- **Edit conversation (read, unread, star, close…)**, **AI replies on / off (for this contact)**
- **Create or update custom object record**
- **Delete contact**: deletes the contact for good. It must be the last step.

**Deals and appointments**
- **Create deal**, **Move deal to stage**, **Set deal status** (open, won, lost, abandoned), **Update deal (name, value, owner)**, **Remove deal**. **Create deal** won't give a contact a second open deal in a pipeline unless the pipeline allows duplicate deals (**Edit pipeline**): it moves the contact's open deal forward to the step's stage instead, and fills in its value if it has none
- **Update appointment status (showed, no-show, cancelled)**: marks the appointment that started the run (otherwise their latest started one) showed or no-show, or cancels it (otherwise their next one) (no message is sent for the cancel).

**Courses, communities and webinars**
- **Give course access**, **Remove course access**, **Give community access**, **Remove community access**
- **Register for webinar**

**Logic**
- **If / else**: checks a condition and sends the contact down "Yes" or "No", then on to the steps after it. Conditions: has / doesn't have a tag, booked, paid, replied (since they entered), has an email / phone, a field equals / is filled in / is at least / contains, Do not disturb is on, has an open deal in a stage, has a deal that's open / won / lost / abandoned, has course or community access, opened or clicked this automation's email, or **a random split (A/B test)**. **Add else if** adds up to 8 more branches.
- **Stop if…**: ends the run if they booked, paid, replied, have or don't have a tag.
- **Goal event (jump here when they reach a goal)**: when the contact reaches the goal (books, pays, replies, submits a form, gets a tag) while on an earlier step, they jump straight here. If they get here without it: go on, wait here until they reach it, or end the workflow.
- **Go to step**: jump to another main step (back to repeat, or ahead), up to a set number of times.
- **Start another automation**, **End another automation**

**Data and other apps**
- **Update custom value**: changes an account-wide custom value (every later message uses the new value).
- **Ask AI (your own AI key)**: the answer is `{{ai.answer}}` and can be saved to a field or custom value.
- **Send webhook**: posts the contact to an https address, optionally signed with a secret.
- **Custom webhook (method, headers, body; use the response)**: call another app's API (GET, POST, PUT, PATCH or DELETE), with headers and a JSON, form or text body. Save values from the response into contact fields, or use `{{webhook_response.*}}` later. Header values are visible to anyone who can edit the workflow.
- **Send Meta event**: sends a Conversions API event (Lead, Purchase, Schedule, CompleteRegistration or a custom name) to the funnel's dataset or one you pick.

### Merge fields

Use merge fields in messages and step fields, for example `{{contact.first_name | there}}` (with a fallback), `{{location.name}}`, `{{custom_values.phone}}`, `{{appointment.start_time}}` and `{{appointment.meeting_location}}` (in workflows started by an appointment, always that appointment, even when the contact has others, with `{{appointment.cancel_reason}}` once cancelled; in other workflows, the contact's next booked one) and `{{trigger_link.<name>}}`. Depending on the trigger you can also use `{{order.*}}`, `{{invoice.*}}`, `{{task.*}}`, `{{quiz.*}}`, `{{record.*}}`, `{{webhook.*}}` and, for funnel workflows, `{{funnel.*}}`.

## Notify your team on WhatsApp

In a **Notify team** step, set **Send by** to **WhatsApp** or **Email and WhatsApp**. Each person gets the message on the phone number saved on their **My profile**. With **The appointment's host** ticked, each closer only hears about their own calls.

1. **Send through**: pick which WhatsApp it goes from.
   - **WhatsApp linked by QR code**: a normal message, no template needed. With more than one linked number, **Send from** picks which one (or the account's default).
   - **Official WhatsApp API**: goes from the account's API number. WhatsApp only delivers a message you write yourself within 24 hours of that person's last message to your number. Team members rarely write to it, so pick an **Approved template** and fill in its variables, for example `{{recipient.first_name}}`, `{{contact.name}}`, `{{appointment.start_time}}` or `{{lead.details}}` (all the lead's details in one line). A template goes out any time. Make one under **Conversations → Templates** (see [WhatsApp](/help/whatsapp)).
2. **If that can't send**: a backup, off by default. Without one, nothing is ever sent another way: if the WhatsApp you picked isn't connected, the step warns you, no WhatsApp goes out and the run log says why. With one, the other kind of WhatsApp is used when the first isn't connected or a send fails.
3. **These WhatsApp numbers**: type up to 10 numbers with their country code, separated by commas, for people who aren't on the team.

Good to know:

- **Missing phone numbers:** the step shows **No phone number** next to people who have none. Admins can click **Add number** there, or on the **Team** page. See [Team](/help/account-team).
- **One message per phone:** if two people (or a person and a typed number) have the same number, it gets one message.
- **A number can't ring itself:** if someone's phone is the same number the step sends from, the step warns you, because their phone may not ring. Pick another number to send from.
- **It never stops the automation:** someone without a number, or a failed send, is skipped, the next steps carry on, and the run log names the person and the reason. If WhatsApp refuses a message later, that's added to the log too.
- **It stays inside your team:** these messages don't show in **Conversations** and never create a contact, also when a team member replies.

## Stop early when… (exit goals and re-entry)

End a contact's run as soon as they take action, so they don't get the rest of the sequence. Tick any of: **They book an appointment**, **They pay**, **They reply (WhatsApp or email)**, **They submit a form**, or **They get a tag** (type the tag).

**Contacts can go through it more than once** (on by default): a contact can enter again each time the trigger fires, though never twice at the same time. Turn it off and a contact who already went through it once (finished, stopped or still in it) isn't started again. Test runs don't count.

## Time window

Tick **Only send messages in a time window**, choose the days and the **From** / **Until** times (in the account's time zone). The workflow's email and WhatsApp steps then only send inside that window. A message reached outside the window waits until it opens, then the run carries on. Other steps (tags, deals, waits, webhooks) aren't held back, and test runs send straight away.

## Test a workflow

1. In the builder, click **Test**.
2. Search **Contacts to test with** by name, email or phone and pick one.
3. Click **Test with <name>**. Your changes are saved first.

The test runs the workflow as saved, even as a draft or paused, within a minute, and skips all waits (they show as "skipped in a test run"). Everything else really happens: messages are sent, tags and fields change, deals move. So test on yourself or a team member. A contact already in the workflow can't be tested until their run ends or is stopped.

## Version history

Each save that changes the name, trigger, steps or exit goals keeps the version it replaced (the newest 50). Click **History** to see them with who replaced them and when, and their trigger and steps. **Restore** (then **Restore version**) puts one back; it's a save too, so the version it replaces stays in History. Unsaved changes are lost on restore. Contacts already in the workflow carry on from the same step number.

## Activity

The **Activity** card shows how many contacts are in progress, completed and failed, and the latest events per contact (each step run, waits and skips with the reason). Click a contact to open them, or **Stop for this contact** to end their run.

You can also add contacts to a workflow by hand: select contacts (or deals) in their lists and use **Add to automation**.

## Rename, duplicate, pause, move and delete

Each workflow's row has a **⋯** menu: **Rename**, **Duplicate** (a draft copy in the same folder; **Open** in the message opens it), **Pause** or **Turn on**, **Move to…** and, at the bottom in red, **Delete**.

Tick several workflows (the box in the header ticks every workflow in the folder) and the bar that appears has **Move to…** and **Delete**.

Before deleting, the confirmation names the workflow (or lists the ones you ticked) and warns you:

- how many contacts are in progress: their runs stop. Messages already sent stay.
- if it's on: new contacts stop starting it.
- if other workflows use it: a **Start another automation** or **End another automation** step that names it is skipped from then on, and an **Email opened or link clicked** trigger on its emails never fires. Fix those workflows afterwards.

To delete one that's on or has contacts in progress, or several at once, type **DELETE**. Deleting can't be undone: if you only want it to stop, **Pause** it instead (the confirmation has a **Pause instead** button). Deleting a folder's last workflow leaves the folder, empty. The builder's **Delete** button asks the same way.

## Folders

- **Folders** work like folders on a computer: click **New folder** to make one, open it, and make more folders inside it (up to 5 levels, for example Clients › Onboarding › Week 1). The path above the list shows where you are; click any name in it to go back up. Each folder shows how many workflows it holds.
- **New workflow** and **New folder** create inside the folder you have open.
- To move a workflow, choose **Move to…** in its row's **⋯** menu and pick a folder, or drag it onto a folder (or onto a name in the path). Folders can be dragged the same way.
- To move several at once, tick their boxes (the box in the header selects every workflow in the folder), click **Move to…** in the bar that appears and pick any folder or subfolder. Dragging a ticked workflow brings the other ticked ones with it.
- A folder's **⋯** menu renames it, moves it into another folder, or deletes it. Deleting a folder never deletes workflows: what was inside moves up one level.
- **Search all workflows** finds a workflow in any folder and shows which folder it's in.
- When you create a funnel, its workflows go in a folder named after the funnel (for example "Webinar funnel"), so they don't sit loose at the top.
- **Duplicate** in the builder (or the row's menu) makes a copy (in the same folder).

## Inbound webhook

Choose the trigger **Inbound webhook (Zapier, Make, Pabbly, your website…)** and save the workflow. The builder shows its own **Webhook URL** with **Copy webhook URL**.

- Another app sends a POST with JSON or form fields (query parameters work too), up to 64 KB and 120 requests a minute.
- The contact is found or created from `email` or `phone` (also `mobile`, `whatsapp`…) and name fields (`name`, `full_name`, `first_name`, `last_name`). One of email or phone is required.
- Fields named like one of your contact custom fields (for example `city`) fill that field.
- Every field is available as `{{webhook.<field>}}` in steps, and a note on the contact lists what was received.
- **Last request** shows the latest request with the merge tag for each field. While the workflow is off, every request is saved there, so send a test first, then build the steps.
- Making a new URL replaces the old one, which stops working at once. Anyone with the URL can add contacts, so keep it private.

## Trigger links

**Automations → Trigger links** are tracked links for messages. Each contact gets their own copy, so a click is recorded on the contact and can start a workflow ("Clicked a trigger link").

1. Click **New trigger link**.
2. Give it a **Name**, where it **Goes to**, and a **Merge tag name** (lowercase letters, numbers and dashes).
3. Put its merge tag, for example `{{trigger_link.free-guide}}`, in an email or WhatsApp message.

The list shows each link's clicks and how many people clicked.

## Lead scoring

**Automations → Lead scoring** gives contacts points for what they do. Click **Add rule**, choose **When a contact** (submits a form, books an appointment, pays, opens an email, clicks a link in an email, replies, gets a tag, visits a page, clicks a trigger link, attends a webinar, completes a course, misses an appointment, unsubscribes from email, has an email bounce), optionally narrow it (which form, calendar, product, tag and so on) and set the **Points** (a minus number takes points away, for example -20 for an unsubscribe).

Each rule is saved as an automation in the "Lead scoring" folder and turned on. The score shows on the contact page and in contact filters. Use the "Lead score reached" trigger, or an If / else on the field "lead_score", to act on it.

## How it connects

- [Forms](/help/forms), [Calendars](/help/calendars), [Payments](/help/payments), [Webinars](/help/webinars), [Courses](/help/courses) and [Community](/help/community) provide triggers.
- [Funnels and websites](/help/funnels-and-websites): funnels create their own automations, and "Visited a page" works with published pages.
- [Email channels](/help/email-channels) and [WhatsApp](/help/whatsapp) must be connected for message steps. Do not disturb is respected for every message.
- [Opportunities](/help/opportunities): deal steps and triggers.
- [Contacts](/help/contacts): tags, fields, notes, tasks, manual actions and lead scores.
- [Custom values](/help/custom-values): `{{custom_values.*}}` and the "Update custom value" step.
- [Reputation](/help/reputation): review requests and rating triggers.

## Use it from AI apps (MCP)

- `list_workflows`, `get_workflow`: list workflows and read one's trigger and steps.
- `create_workflow`: builds a workflow in one call (trigger, steps, exit goals, re-entry and time window), saved as a draft.
- `update_workflow`: changes the name, trigger, steps or exit goals.
- `update_workflow_step`: changes one step (an email's subject, a wait's length, a tag) and leaves every other step as it is.
- `set_workflow_status`: turns a workflow on or pauses it.
- `regenerate_workflow_webhook`: a new Inbound webhook URL (the old one stops at once).
- `test_workflow`: runs it for one contact, skipping waits.
- `list_workflow_versions`, `restore_workflow_version`: version history.
- `move_workflows_to_folder`: puts workflows in a folder.
- `create_email_sequence`, `update_email_sequence`: older names for creating and updating workflows.
- `list_manual_actions`, `finish_manual_action`: the manual action queue.
- `list_whatsapp_templates`, `get_whatsapp_template`, `create_whatsapp_template`: WhatsApp API templates for message steps.

## Troubleshooting

- **"Only admins can build automations."** Ask an admin or your agency.
- **"Describe the automation in a sentence or two: what starts it and what should happen."** Build with AI needs at least a short description (10 characters or more).
- **Save errors name the step**, for example "Step 2 (send_whatsapp) template: …". Fix that field and save again.
- **Nobody is entering the workflow.** Check it is **On** (not Draft or Paused), the trigger's options (form, calendar, product, tag), and whether re-entry is off for contacts who already went through it.
- **Messages aren't sent.** Check the contact has an email or phone, isn't on Do not disturb, and that email or WhatsApp is connected. WhatsApp API free text only works within 24 hours of the contact's last message; use an approved template otherwise. A time window may be holding messages.
- **The test didn't start.** The contact may already be in the workflow. Stop their run under Activity, then test again.
- **"Visited a page" doesn't start for a visitor.** Only known contacts count: they must have filled in a form, booked or bought from that browser before.
- **Inbound webhook answers 422.** The request had no email or phone. 404 means the URL is wrong or was replaced; 429 means too many requests.
