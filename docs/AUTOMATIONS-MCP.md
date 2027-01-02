# Automations through MCP

AI apps connected to the MCP endpoint (`/api/mcp`) build automations (workflows) and WhatsApp templates
end to end. Everything runs as the signed-in person (RLS applies). Building workflows needs an admin level
with the Automations module; WhatsApp templates need an admin.

## Workflows

| Tool | What it does |
|---|---|
| `create_workflow` | One call: `name`, `trigger`, `steps`, `exit_on`. Saved as a **draft**; turn it on with `set_workflow_status` after the person agrees. |
| `update_workflow` | Change the name, trigger, steps (replaces all of them) or exit goals; only what's passed changes. |
| `update_workflow_step` | Change one step by its `step_id` (also inside an If / else): only the fields in `changes` change, every other step is saved as it was (`updateWorkflowStep`, with the workflow locked while it's read and saved). The merged step is checked like any other; its type and id can't change, and a field the step doesn't have is refused. A `send_email` step takes one of `template_id`, `html`, `blocks` or `text` for new content; its subject and preview text stay unless passed. |
| `create_email_sequence`, `update_email_sequence` | The earlier names; they do exactly the same. |
| `get_workflow`, `list_workflows`, `set_workflow_status` | Read a workflow (its stored JSON) and turn it on or pause it. |
| `list_workflow_folders` | The account's folders (they nest): `id`, `name`, `parent_id`, `path` ("Clients / Onboarding") and how many automations each holds. |
| `create_workflow_folder` | A folder: `name` inside `parent_id` (omit for the top), or a whole `path`, making the folders that are missing. |
| `update_workflow_folder`, `delete_workflow_folder` | Rename a folder and/or move it inside another (`parent_id`, `null` = the top); delete one (its automations and subfolders move up a level, nothing is deleted). |
| `delete_workflow`, `delete_workflows` | Delete one automation, or several at once (up to 200; all or nothing), for good. Needs "Delete automations". `delete_workflows` also returns `contacts_stopped`, `not_found` and `references` (see "Deleting automations" below). Ask the user first. |
| `move_workflows_to_folder` | Put automations in a folder: `folder_id` (`null` = out of any folder) or `folder`, a name or path (missing folders are made; `""` = out of any folder). `list_workflows` shows each one's `folder_id` and `folder_path`. |

**Folders.** The Automations page works like GHL's Automation > Workflows: folders hold workflows and other folders
(folder > subfolder > ..., 5 levels at most). The list shows the open folder's subfolders (with how many workflows are
in each, subfolders included) and its workflows, with the path above it (**All workflows › Clients › Onboarding**,
each name a link; the address is `?folder=<id>`). **New folder**, **New workflow** and **Build with AI** create
inside the open folder. A folder's menu renames it, moves it (with everything in it) or deletes it; deleting never
deletes workflows: its workflows and subfolders move up into the folder it was in (a subfolder whose name is taken
there gets " (2)"). Admins move a workflow from its row's menu or by dragging it (or a folder) onto a folder or
onto a name in the path (**Move to…** in the row's **⋯** menu, or **Move to…** for the ticked ones). **Search all workflows** finds them in any folder and shows where each is. Folder names are
1–40 characters, without "/", and unique among siblings (case ignored). "Duplicate" keeps the folder.
A new funnel's automations go in a folder named after the funnel ("Webinar funnel", "Paid VSL funnel"), made at
the top if the account has none of that name; a copied funnel's automations go in a folder named after the copy.

Stored in `workflow_folders` (`parent_id`, migration 0885; RLS like `workflows`: read with the Automations module,
written by account admins) and `workflows.folder_id`. A database trigger keeps `workflows.folder` (the folder's
name, the earlier flat folders) in step with `folder_id` (`app.workflow_folder_sync`, 0886), so anything that files
an automation by name still works: lead scoring rules (the **Lead scoring** folder), funnel copies and templates.
A copy from another account lands in the top-level folder of that name, made if the account has none (folder ids
differ per account, so templates carry only the name; a template push never moves an account's copy by id). The
folder names in use before nesting became top-level folders. `app.workflow_folder_check` refuses a folder inside
itself or one of its own subfolders, and more than 5 levels.

**Version history.** Each save that changes an automation's name, trigger, steps or exit goals keeps the version
it replaced (GHL's workflow version history): **History** in the builder lists them newest first, with when each
was saved, when and by whom it was replaced, its trigger and its steps (opened under the trigger line). **Restore**
puts one back; it's an ordinary save, so the version it replaces is kept and a restore can be undone. Unsaved
changes in the builder are lost on restore (the dialog says so). Contacts already in the automation carry on from
the same step number, as after any other edit. The newest 50 versions per automation are kept; deleting the
automation deletes them. Moving it to a folder, turning it on or off and webhook samples don't make versions.
Versions are written only by a database trigger on `workflows` (`app.keep_workflow_version`, SECURITY DEFINER;
`workflow_versions`, migrations 0622 and 0623); people who can open automations read them, nobody writes them
directly, and restoring needs the right to edit automations. The connector has `list_workflow_versions` and
`restore_workflow_version`. Changes made through the connector (`update_workflow`) or by a funnel's setup are
saves too, so they make versions as well.

**Test run.** **Test** in the builder runs the automation as saved for one contact (GHL's "Test workflow"), even
while it's a draft or paused: pick a contact (search by name, email or phone) and the runner starts it within a
minute. Waits are skipped: Wait, Drip, Wait for an event, Wait until and Wait for a time window each show as
"skipped in a test run" in the activity, so the whole automation runs straight through (Go to step still stops at
its limit). Everything else really happens: messages are sent, tags and fields change, deals move. So test on
yourself or a team member. Unsaved changes are saved first. A contact who is already going through the
automation can't be tested on until their run ends or is cancelled under Activity. The run's first activity line
is "test run"; otherwise it shows like any other run, and it doesn't fire the automation's trigger. Starting one
needs the right to edit automations and to see the contact (`app.test_workflow`, SECURITY DEFINER, migration
0624); runs are marked `context.test` and the runner claims those of automations that aren't on with
`app.claim_workflow_runs` (app_service). The connector has `test_workflow`.

Every step is checked before anything is saved (`packages/core/src/workflow-check.ts`): an error names the
step, its type and the field, e.g. `Step 2 (send_whatsapp) template: Template names are lowercase…`,
`Step 1 yes 1 (add_tag) tag: …` inside an If / else, or `unknown step type "send_sms". Types: …`. Up to five
problems come back in one message. Triggers and exit goals are checked the same way. Missing step ids are
added; defaults (e.g. `ifPassed`) are filled.

### Deleting automations

Each row of the Automations list has a **⋯** menu: **Rename**, **Duplicate** (a draft copy, "<name> (copy)"; the
toast opens it), **Pause** or **Turn on**, **Move to…** and, last and in red, **Delete**. Ticking workflows adds
**Delete** next to **Move to…**. The editor's header has **Delete** too.
Admins (account admins and the agency's team) see these; **Delete** also needs **Delete automations**
(`automations.delete`, a sensitive key like the other modules' deletes: Account owner and admin and Agency owner, admin
and manager have it; agencies give or take it on Roles).

Before deleting, the dialog names the workflow (or lists the ticked ones) and checks what it touches
(`workflowDeleteImpact`): how many contacts are in progress ("2 contacts are in progress and will stop"), whether one is
on, and other automations that point at it: a **Start another automation** or **End another automation** step (skipped
once it's gone; `app.workflow_start_other` reports it missing) or an **Email opened or link clicked** trigger on its
emails (never fires again). It suggests **Pause instead** (with a button when one is on). Deleting one that's on, one
with contacts in progress, several at once, or when the check failed needs **DELETE** typed. The deleted rows leave the
list at once, with a toast; deleting a folder's last workflow leaves the folder, empty.

A delete takes the workflow's history, versions and contacts' runs with it (running ones stop); messages already sent
stay. It runs as the person (`deleteWorkflows`): row-level security needs `automations.delete` on top of what writes
workflows (policy `workflows_delete_key`, migration 1427), all or nothing, and the audit trigger logs each one in
`audit_log`. Migration 1427 gave the key to everyone who could delete workflows before (built-in roles, agencies'
versions of them and custom roles with "Edit settings", and people given "Edit settings" one by one).

### Steps

The tool's `steps` description carries this same reference (`stepReference()`), so the AI app always sees
the current list.

| Step | Example | Fields |
|---|---|---|
| `wait` (Wait) | `{"type":"wait","amount":2,"unit":"days"}` | unit: minutes \| hours \| days; amount 1-365. |
| `wait_event` (Wait until event time) | `{"type":"wait_event","amount":1,"unit":"hours","when":"before","source":"webinar","ref":"","ifPassed":"skip_messages"}` | when: before \| after \| day_of (at time 'HH:MM', default 09:00, in timezone, default the account's, on that day); source: webinar \| appointment \| custom_value (ref = its key) \| date (ref = ISO date-time with its offset; for day_of a date, YYYY-MM-DD, and only time decides when that day) \| funnel (the funnel's event start); ifPassed: skip \| skip_messages. |
| `wait_until` (Wait until they reply, book, pay… (or time runs out)) | `{"type":"wait_until","condition":"replied","amount":2,"unit":"days"}` | Carries on as soon as the contact replies, books, pays, has the tag, or opens / clicks a link in this workflow's email (condition: replied \| booked \| paid \| has_tag (tag) \| opened \| clicked (stepId: the send_email step's id, '' = any email this run sent); counted from when this step began), or once amount / unit has passed, whichever is first. Checked every few minutes. Follow it with an if_else on the same condition to treat the two outcomes differently. |
| `wait_window` (Wait for a time window) | `{"type":"wait_window","days":["mon","tue","wed","thu","fri"],"from":"09:00","to":"18:00"}` | Carries on only inside the window (days: mon \| tue \| wed \| thu \| fri \| sat \| sun; from / to 'HH:MM', to may be '24:00') in the client account's time zone: straight on when inside, else waits until it next opens. E.g. before a sales WhatsApp, so it doesn't go out at night. |
| `register_webinar` (Register for webinar) | `{"type":"register_webinar","webinarId":"<webinar id>"}` |  |
| `send_email` (Send email) | `{"type":"send_email","subject":"Your seat is confirmed, {{contact.first_name}}","text":"Plain text email…","preheader":"Preview text in the inbox"}` | One of template_id (an email template), html (custom HTML), blocks (a block design) or text (plain). preheader: the inbox preview text (for text emails the email is sent as a simple design so it shows). |
| `send_whatsapp` (Send WhatsApp message) | `{"type":"send_whatsapp","channel":"qr","body":"Hi {{contact.first_name}}, …"}` | channel qr: free text through the linked WhatsApp, any time (body). channel api: the official Cloud API, either an approved template (template = its name, language, params for {{1}}, {{2}}…, header for a header variable, urlButtons [{ index, param }] for link buttons ending in {{1}}) or free text in body (only within 24 hours of the contact's last message). |
| `send_whatsapp_template` (Send WhatsApp template) | `{"type":"send_whatsapp_template","template":"masterclass_reminder","language":"en","params":["{{contact.first_name}}","7 pm"]}` | Older form of send_whatsapp with channel api + template; params fill {{1}}, {{2}}… in order. list_whatsapp_templates shows each approved template's variables. |
| `add_tag` (Add tag) | `{"type":"add_tag","tag":"registered"}` |  |
| `remove_tag` (Remove tag) | `{"type":"remove_tag","tag":"cold"}` |  |
| `create_opportunity` (Create deal) | `{"type":"create_opportunity","pipelineId":"<pipeline id>","stageId":"<stage id>","title":"{{contact.name}}","value":0}` | A value of 0 is filled in (0920), first match wins: in a **Payment received** run the paid order's amount; in an **Appointment booked** run on a paid calendar its product's price; in a funnel's automation the funnel's offer (its first checkout step's product, else the offer product in its settings or the product it made), with that currency. The same applies when Move deal to stage creates the deal. A value typed in the step wins. When the pipeline doesn't allow duplicate deals (the default, 0930), a contact who already has an open deal there keeps it: the step moves that deal forward to its stage (never back) and fills in the value only when the deal has none. |
| `move_opportunity` (Move deal to stage) | `{"type":"move_opportunity","pipelineId":"<pipeline id>","stageId":"<stage id>","createIfMissing":true,"title":"{{contact.name}}: …","forwardOnly":true,"markWon":false}` | Moves the contact's latest deal in the pipeline, or makes one (title, "New deal" when empty). `forwardOnly` (0850, "Only move it forward"; on unless `false` is sent, 0852): a deal already in a later stage (board order) stays there, so a buyer who fills the registration form again isn't pulled back from Paid; the run's history says "kept in its later stage". A lost deal (status lost or abandoned, or in a stage named "Lost") is never further along: it moves (0851). It's checked every time the step runs, so a re-entry honours it; a submission while the contact's run is still active starts no new run and moves nothing. `markWon: true` ("Mark the deal as won"): the deal is marked won as it moves, whatever the stage is called. Funnel templates turn `forwardOnly` on for every stage move, except the ones whose point is to come back from a later stage: booking again after a no-show (call funnels' W2, CAM's W4) and attending after being marked no-show (free webinar W2, paid webinar W3). The Paid VSL "W2 Paid" step marks the deal won. 0850 and 0851 did the same for funnels made before. In an **Order paid** automation (0848) it also sets the deal's value to the paid order's amount (paise to rupees, with the currency), renames it to the step's title with the contact's current name, and marks it won when the stage's name has the word "won" ("Won", "Closed won"); otherwise it stays open with the value. |
| `set_opportunity_status` (Set deal status) | `{"type":"set_opportunity_status","pipelineId":"<pipeline id or empty for any>","status":"won"}` | status: open \| won \| lost \| abandoned (lostReason for lost); applies to the contact's latest deal in the pipeline. |
| `remove_opportunity` (Remove deal) | `{"type":"remove_opportunity","pipelineId":"","all":false,"openOnly":true}` | Deletes the contact's latest deal in the pipeline (pipelineId '' = any), or all of them (all: true, up to 50); openOnly: true = only open deals (won, lost and abandoned ones stay). Skipped when there's none. Can't be undone. |
| `update_opportunity` (Update deal (name, value, owner)) | `{"type":"update_opportunity","pipelineId":"","openOnly":true,"title":"","value":"{{webhook.amount}}","valueMode":"add","owner":"keep","userId":""}` | Changes the contact's latest deal in the pipeline (empty = any; only open deals unless openOnly is false; GHL's "Update opportunity"). title and value may use merge fields; empty = keep. valueMode: set \| add (add can take away with a negative amount; the value never goes below 0). owner: keep \| contact (the contact's owner) \| user (userId, a team member of the account). Skipped when there's no such deal or nothing changes |
| `number_math` (Math operation (number field)) | `{"type":"number_math","field":"visits","op":"add","amount":"1"}` | field: a number or money custom field key; op: add, subtract, multiply or divide; amount: a number or merge fields that give one ({{webhook.amount}}). Blank counts as 0; skipped when the field isn't a number field, the amount isn't a number or it would divide by 0. |
| `update_appointment` (Update appointment status) | `{"type":"update_appointment","status":"no_show","calendarIds":[]}` | GHL's Update appointment status. status: completed (showed) \| no_show: the contact's latest booked appointment that has started (last 30 days); cancelled: their next upcoming booked one, also removed from the connected Google / Outlook calendar (no message goes to them). calendarIds: only these calendars ([] = any, or the calendars an appointment trigger is narrowed to, the way `{{appointment.*}}` picks). Starts appointment_completed / appointment_no_show / appointment_cancelled workflows like a change by the team. Skipped when there's no such appointment. |
| `formatter` (Formatter (text, number, date)) | `{"type":"formatter","action":"date_format","input":"{{contact.date_of_birth}}","option":"d MMMM yyyy","field":""}` | GHL's Formatter. action: upper \| lower \| title \| trim \| first_word \| replace (option find, option2 replace with) \| truncate (option = characters) \| number_format (option = decimals; 1,23,456) \| currency (option = code, default INR: ₹1,999.00) \| round (option = decimals) \| date_format (option: d MMM yyyy, d MMMM yyyy, dd/MM/yyyy, MM/dd/yyyy, yyyy-MM-dd, EEEE, "EEEE, d MMMM") \| date_add (option = whole number, minus takes away; option2 = days \| weeks \| months; gives yyyy-MM-dd). input takes merge fields; dates as 2026-12-04, 04/12/2026 (day first), 4 Dec 2026 or a date-time (account time zone). The result is `{{formatter.result}}` in later steps (kept across waits; the latest Formatter wins); field (a contact field key) also saves it. Skipped when the input isn't a number / date. |
| `update_field` (Update contact field) | `{"type":"update_field","field":"city","value":"{{webhook.city}}"}` | field: first_name, last_name, company_name, source or a contact custom field key (list_custom_fields). value: text with merge fields, turned into the field's type (numbers, yes / no, 30/11/2026, choices by name, several choices comma-separated); empty clears it. {{right_now.date}} is today in the client account's time zone. |
| `adjust_score` (Change lead score) | `{"type":"adjust_score","mode":"add","amount":10}` | mode: add \| subtract \| set; amount 0-100000. Raising the score can start "Lead score reached" automations. |
| `assign_owner` (Assign owner) | `{"type":"assign_owner","userIds":["<user id>"],"keepExisting":true}` | userIds: people on the account's team (list_team); with several, whoever owns the fewest contacts. keepExisting: leave an existing owner alone. |
| `remove_owner` (Remove owner) | `{"type":"remove_owner"}` | Clears the contact's owner (GHL's "Remove assigned user"); skipped when they have none. |
| `delete_contact` (Delete contact) | `{"type":"delete_contact"}` | Deletes the contact for good (deals, notes, tasks and conversations with them) and ends the run; their other runs are cancelled. Can't be undone. Must be the last step of the workflow or of its If / else branch; only people with "Delete contacts" can save it (GHL's "Delete contact"). |
| `edit_conversation` (Edit conversation (read, unread, star, close…)) | `{"type":"edit_conversation","action":"unread"}` | action: read \| unread \| star \| unstar \| close \| open, on the contact's conversation in Conversations (for the whole team). Skipped when the contact has no conversation yet or it already is. |
| `set_conversation_ai` (AI replies on / off (for this contact)) | `{"type":"set_conversation_ai","on":false}` | on: false stops the AI replying in the contact's conversation (like "Stop AI" in Conversations; the team takes over), true lets it reply again with its reply count started over. AI replies must be on for the account. Skipped when the contact has no conversation yet or it already is. |
| `set_dnd` (Set Do not disturb) | `{"type":"set_dnd","channels":["whatsapp"],"on":true}` | channels: email and / or whatsapp (WhatsApp covers the Cloud API and QR numbers); on: true turns Do not disturb on (nothing is sent there, by people, automations or broadcasts), false turns it off. A note on the contact says which automation did it. |
| `add_note` (Add note) | `{"type":"add_note","body":"Came in from the {{contact.source}} form"}` |  |
| `create_task` (Create task) | `{"type":"create_task","title":"Call {{contact.first_name}}","body":"","dueAmount":1,"dueUnit":"days","assignTo":"owner"}` | dueAmount 0 = no due time; dueUnit: minutes \| hours \| days (after the step runs); assignTo: owner (the contact's owner) \| user (userId from list_team) \| none. |
| `manual_action` (Manual action (call, WhatsApp, email): wait for the team) | `{"type":"manual_action","kind":"call","title":"Call {{contact.first_name}} about the masterclass","instructions":"Ask if they have questions; offer the 1:1 call.","assignTo":"owner"}` | kind: call \| whatsapp \| email \| other. Adds it to Contacts → Manual actions and waits there until someone marks it done or skips it (no time limit; a test run skips it). assignTo: owner \| user (userId from list_team) \| none (anyone on the team). |
| `notify_team` (Notify team) | `{"type":"notify_team","to":"admins","recipients":["admins","host"],"subject":"New booking: {{contact.name}}","body":"{{appointment.date}} at {{appointment.time}}","includeLead":true}` | recipients: any of admins \| host (the appointment's host: assigned closer, round robin included) \| owner (the contact's owner) \| members (userIds) \| emails (emails: comma-separated, up to 10) \| phones (phones: comma-separated WhatsApp numbers with country code, up to 10). Without recipients, to: admins \| emails works as before. channel: email \| whatsapp \| both (WhatsApp goes to the phone on each person's My profile; `list_account_people` shows who has one, `set_team_member_phone` adds it). WhatsApp fields: whatsappVia: qr (default, normal messages) \| api; whatsappNumber: "default" or a QR number's id (`list_whatsapp_numbers`); whatsappBackup: none (default) \| qr \| api, used only when set; for api: template (approved name), language, params, header, urlButtons ([{index, param}]), without a template only people who wrote to the API number in the last 24 hours get it. See docs/AUTOMATIONS.md "Notify team on WhatsApp". includeLead adds the lead's details. Merge fields: {{recipient.first_name}} (the team member it goes to), {{lead.details}}, {{lead.link}}, {{appointment.date}}, {{appointment.time}}, {{appointment.calendar_name}}, {{appointment.host_name}}, {{appointment.meeting_link}}, {{appointment.status}} (times in the host's time zone from My profile, else the calendar's, else the account's), {{form.name}}, {{form.answers}}. One message per person; people without an email or phone number are skipped and logged with the reason. |
| `grant_course` (Give course access) | `{"type":"grant_course","courseId":"<course id>"}` |  |
| `grant_community` (Give community access) | `{"type":"grant_community","communityId":"<community id>"}` |  |
| `revoke_course` (Remove course access) | `{"type":"revoke_course","courseId":"<course id>"}` | Skipped when they had no access; removing a bundle also removes the courses only it gave |
| `revoke_community` (Remove community access) | `{"type":"revoke_community","communityId":"<community id>"}` | Skipped when they weren't a member |
| `request_review` (Ask for a review) | `{"type":"request_review","channel":"whatsapp_qr"}` | channel: email \| whatsapp_qr \| whatsapp. |
| `stop_if` (Stop if…) | `{"type":"stop_if","condition":"has_tag","tag":"buyer"}` | condition: booked \| paid \| replied \| has_tag \| missing_tag (tag). |
| `start_workflow` (Start another automation) | `{"type":"start_workflow","workflowId":"<workflow id>"}` | Starts the contact in another active workflow of the account (list_workflows); this one carries on. Skipped if they're already in it, it isn't active, or workflows have started each other 5 times in a row. |
| `end_workflow` (End another automation) | `{"type":"end_workflow","workflowId":"<workflow id>"}` | Ends the contact's run of that workflow; workflowId '' ends every other workflow they're in (never this one). |
| `update_custom_value` (Update custom value) | `{"type":"update_custom_value","key":"next_webinar_date","value":"{{webhook.date}}"}` | Sets one of the client account's custom values (key as in {{custom_values.<key>}}; shared by every contact, so later messages to anyone use it). value takes merge fields, up to 5,000 characters. Skipped when the account has no custom value with that key (create it first). |
| `save_object_record` (Create or update custom object record) | `{"type":"save_object_record","objectId":"<custom object id>","mode":"update","name":"{{webhook.policy_number}}","values":[{"key":"premium","value":"{{webhook.premium}}"}]}` | GHL's custom object actions. `mode` `update` changes the contact's latest linked record of the object (or adds one when they have none); `create` always adds one. `name` (merge fields) is the record's name: needed to add one, kept on an update when it comes out empty. `values` set fields by key (an empty result leaves the field alone; each value must fit its field like on the record form, otherwise the step is skipped with the reason). The record is linked to the contact (which starts `object_record` "added" workflows; changes start "changed" ones), and later steps' `{{record.*}}` show it. Runner helpers `app.workflow_object_target` and `app.workflow_save_object_record` (migration 0825, app_service only) |
| `ai_prompt` (Ask AI (your own AI key)) | `{"type":"ai_prompt","prompt":"Summarise this enquiry in one line: {{webhook.message}}","saveTo":"field","target":"enquiry_summary"}` | GHL's GPT action, on the client account's own AI key (Settings → AI; Claude, OpenAI, Gemini or OpenRouter, billed to the client). prompt (up to 4,000 characters) takes merge fields; the answer is plain text up to 4,000 characters and is `{{ai.answer}}` in every later step (kept across waits; the latest Ask AI step wins). saveTo: none \| field (target: a contact field key, like Update contact field) \| custom_value (target: a custom value key). Each answer counts as one AI request in the agency's monthly limit. Skipped, with the reason in the log, when the account has no AI key, the limit is reached or the AI fails; the run carries on. |
| `drip` (Drip (let contacts through in batches)) | `{"type":"drip","batchSize":50,"every":1,"unit":"hours"}` | GHL's Drip mode: at most batchSize (1-100,000) contacts every `every` (1-720) minutes \| hours \| days. The first batch goes straight on; later contacts wait for the next batch with room, then carry on (batches are counted per step across all runs of the workflow, so a big import or a busy trigger is spread out). The log shows when each waiting contact's batch is due. |
| `goal` (Goal event (jump here when they reach a goal)) | `{"type":"goal","goal":"appointment_booked","tag":"","ifNotMet":"continue"}` | Main steps only (not inside an If / else). goal: appointment_booked \| order_paid \| replied \| form_submitted \| tag_added (tag). When the contact reaches the goal while on an earlier step, waits and manual actions included, they jump here and go on with the next step (a manual action they were waiting on is cancelled); one they're already past changes nothing. Reached the normal way without the goal, ifNotMet: continue (go on) \| wait (park here until they reach it) \| end (end the run); a tag goal they already have counts as reached. The database marks the run when the goal happens (`app.exit_workflows`, migration 0828) and the runner moves it. |
| `go_to` (Go to step) | `{"type":"go_to","stepId":"<id of a main step>","times":3}` | Jumps to a main (top-level) step of this workflow, back to repeat steps or ahead; give that step an id (e.g. "id":"follow_up") and use it as stepId. times 1-100: how often per run, then it carries on with the next step. Put a wait in the loop, e.g. wait 1 day → send_email → go_to (times 3) for three daily reminders. |
| `if_else` (If / else) | `{"type":"if_else","condition":"has_tag","tag":"vip","yes":[{"type":"add_tag","tag":"priority"}],"no":[{"type":"wait","amount":1,"unit":"days"}]}` | condition: has_tag \| missing_tag (tag), booked, paid, replied, has_email, has_phone, field_equals (field, value), field_not_empty (field), field_at_least (field, value), field_contains (field, value), dnd_on (field: email | whatsapp | any), in_stage (field = a stage id: an open deal in that stage), has_course (field = a course id: access right now), has_community (field = a community id: a member right now), deal_status (field = a pipeline id or '' for any, value = open \| won \| lost \| abandoned: they have a deal with that status), opened_email \| clicked_email (field = a send_email step id of this workflow, '' = any: they opened / clicked a link in an email this run sent; built-in email only, a click counts as an open), random (value = the percent 1-99 that goes down yes, e.g. '50' for an A/B test); yes / no: lists of steps (no if_else inside). branches (optional, up to 8): else-if branches `[{ id, condition, tag, field, value, steps }]` with the same condition fields, checked in order when the main condition is false; the first that matches runs its steps, no runs when none does (e.g. lead_score at least 80 → yes, else if at least 40 → nurture, no → cold). field: first_name, last_name, email, phone, company_name, source, lead_score or a contact custom field key. |
| `webhook` (Send webhook) | `{"type":"webhook","url":"https://hooks.example.com/lead","secret":""}` |  |
| `custom_webhook` (Custom webhook (method, headers, body; use the response)) | `{"type":"custom_webhook","method":"POST","url":"https://api.example.com/v1/leads?source={{contact.source}}","headers":[{"key":"Authorization","value":"Bearer <their API key>"}],"contentType":"json","body":"{\"email\": \"{{contact.email}}\", \"name\": \"{{contact.name}}\"}","saveTo":[{"path":"data.id","field":"crm_id"}]}` | GHL's Custom Webhook: call another app's API. method: GET \| POST \| PUT \| PATCH \| DELETE. url: a public https address; merge fields in it are URL-encoded. headers: up to 10 (name: letters, digits and -; not Host, Content-Length and the like); values take merge fields and are stored with the workflow, visible to anyone who can edit it. contentType: json (merge values are JSON-escaped, so put them inside quotes; the filled-in body must be valid JSON) \| form (URL-encoded) \| text; no body for GET. The answer (up to 64 KB) is `{{webhook_response.http_status}}` and the JSON's fields in lower case, dots for nesting and numbers for lists (`{{webhook_response.data.id}}`, `{{webhook_response.items.0.name}}`; at most 5 levels, 200 values of 1,000 characters), or `{{webhook_response.body}}` for a plain-text answer; kept across waits, the latest Custom webhook wins. saveTo: up to 10 `{path, field}` copying response values into contact fields (as Update contact field). No private addresses, no redirects, 10 seconds; a failure (or a non-2xx answer) is logged and the run carries on. |
| `meta_event` (Send Meta event) | `{"type":"meta_event","datasetId":"","event":"Lead","actionSource":"auto","value":"","currency":"INR"}` | datasetId '' uses the funnel's dataset; event: a standard event (Lead, Purchase, CompleteRegistration, Schedule…) or a custom name; a Purchase needs value. |

What the contact-record steps do:
- **Update contact field**: the value (merge fields work) is checked against the field the way a CSV import is: a
  number, yes / no, a date (30/11/2026 or 2026-11-30), a time, one of the field's choices (several comma-separated
  for multi-choice). If it doesn't fit, the step is skipped and the history says why; an empty value clears the field.
  Read-only fields (filled by the app) and email / phone (they identify the contact) aren't changed. Later steps'
  merge fields see the new value.
- **Assign owner**: only people who can open the client account count. With several, the contact goes to whoever owns
  the fewest of its contacts (ties at random), so leads are shared out evenly. "Keep their current owner" (default)
  leaves an owned contact alone.
- **Set deal status**: the contact's most recent deal in the pipeline (or any pipeline); skipped when they have none.
  It fires "Deal status changed" automations like a change made by hand.
- **Add note**: shows in the contact's Notes with no author (written by the automation).
- **Change lead score**: adds to, takes from or sets the contact's lead score (docs/CONTACTS.md "Lead score"). The history
  shows the new score, and later steps' `{{contact.lead_score}}` sees it.
- **Create task**: adds a task on the contact (docs/CONTACTS.md "Tasks"). The due time counts from when the step runs.
  "The contact's owner" leaves it unassigned when the contact has no owner; a chosen person who has left the account
  also leaves it unassigned.
- **Manual action**: see "Manual actions" below.

`send_email` is written in the tool's short form and stored as `{ subject, body, design }`:
- `template_id`: copies an email template's design (and subject when none is given);
- `html`: custom HTML; `blocks`: a block design (docs/EMAIL-TEMPLATES.md);
- `text`: plain text. With a `preheader` it is sent as a simple text design (one text block per paragraph),
  so the inbox preview shows;
- `preheader` (any of them): the inbox preview text, per step.

WhatsApp steps:
- `send_whatsapp` with `channel: "qr"` sends free text (`body`) through the linked WhatsApp, at any time.
- `send_whatsapp` with `channel: "api"` uses the Cloud API:
  - an approved template: `template`, `language`, `params` for `{{1}}`, `{{2}}`…, `header` for a header
    variable, and `urlButtons: [{ index, param }]` for link buttons ending in `{{1}}`;
  - or free text in `body`, only within 24 hours of the contact's last message.
- `get_whatsapp_template` returns the ready-made step for each template.

Merge fields such as `{{contact.first_name}}`, `{{custom_values.<key>}}` and `{{trigger_link.<slug>}}`
work in texts and parameters.

### Manual actions

GHL's Manual Actions: a step that asks the team to do something by hand and waits for them.

- The step (`manual_action`) has a kind (call, WhatsApp message, email or something else), a title and instructions
  (both take merge fields), and who it's for: the contact's owner, someone on the team, or anyone. "The contact's
  owner" with no owner, or a person who has left the account, leaves it open to anyone.
- When a run reaches it, the action shows under **Contacts → Manual actions** (also from Tasks, and as a button with
  the count on the contacts list), oldest first, with the contact's phone and email, **Call** (`tel:`), **WhatsApp**
  (wa.me), **Email** (`mailto:`), **Conversation** (opens the contact's inbox thread) and the automation it came from.
  Filters: Everyone / Mine / Anyone (not given out), and To do / Done / Skipped.
- **Mark done** or **Skip**, with an optional "What happened" note: the run carries on at once (the next runner tick),
  and its history shows "Manual call done by Priya: “Booked for Friday”" (a skip is logged as skipped). An action can be
  handed to someone else while it's open. Finished actions can't be changed.
- The run waits with no time limit (it checks again every 6 hours). If the run stops (finished by a goal or "End another
  automation", stopped by hand, the contact merged or deleted), its open action leaves the queue. If a Go to step
  brings the run back to the same step, a new action is added.
- A test run skips the step. AI connector: `list_manual_actions` and `finish_manual_action` (docs/MCP-TOOLS.md).
- Who sees them: people with the contacts module, for contacts they can see, plus the actions given to them (as for
  tasks). Only the automations runner adds them; people can only finish, skip, note or hand over open ones (table
  `manual_actions`, function `app.workflow_manual_action`, migrations 0629–0630).

### Triggers

- `{"type":"form_submitted","formIds":["<form id>"]}`
- `{"type":"form_ai_rejected","formIds":["<form id>"]}` / `{"type":"form_ai_approved","formIds":["<form id>"]}`: "Form lead rejected by AI" (once per response) and "Form lead approved by AI" (docs/FORMS.md "AI answer check"). Steps can use {{form.name}}, {{form.answers}}, {{form.ai_result}} and {{form.ai_reasons}}.
- `{"type":"tag_added","tag":"lead"}`
- `{"type":"tag_removed","tag":"lead"}`
- `{"type":"opportunity_stage_changed","pipelineId":"<pipeline id>","stageId":"<stage id>"}`: a deal created in the stage or moved to it (null pipeline / stage = any; a stage needs its pipeline)
- `{"type":"opportunity_status_changed","pipelineId":null,"status":"won"}`: status `won`, `lost`, `abandoned`, `open` (reopened) or null (any change)
- `{"type":"opportunity_stale","pipelineId":null,"stageId":null,"days":14}`: "Deal stuck in a stage" (GHL's Stale Opportunities). An open deal (in that pipeline / stage; null = any) that nobody has changed for `days` days (1-365): not moved, renamed, re-valued, reassigned or its status changed. Starts for the deal's contact once per quiet spell: if the deal changes and goes quiet again, it starts again; a contact already in the automation is tried again later. Checked by the jobs tick every few minutes. A stage needs its pipeline.
- `{"type":"checkout_abandoned","productId":null,"productIds":["<product id>"],"minutes":60}`: "Checkout abandoned" (GHL's abandoned cart / order form). Someone filled in their details on a product's checkout (`/pay/<product id>`; any product, or the ones listed) but hasn't paid after `minutes` (10-10,080, default 60). Only their latest try per product counts, and none once they've paid for it; checkouts older than the wait plus 2 days are left alone. The person becomes a contact (matched by email / phone; source "Checkout: <product>") and the automation starts once per order. Steps can use `{{order.product_name}}`, `{{order.amount}}` (e.g. ₹1,999.00), `{{order.currency}}`, `{{order.coupon_code}}` and `{{order.checkout_link}}` (back to the checkout). Upsells / downsells, document and subscription payments don't count. Checked by the jobs tick every few minutes.
- `{"type":"invoice_overdue","days":3}`: "Invoice overdue" (GHL's invoice overdue / payment reminders). A sent or viewed invoice of a contact still unpaid `days` days after its due date (0 = on the due date, up to 365), by the client account's time zone. Once per invoice and due date (moving the due date starts it again); invoices that became due more than 7 days before the trigger date are left alone. Steps can use `{{invoice.number}}`, `{{invoice.title}}`, `{{invoice.total}}`, `{{invoice.amount_due}}` (total less what's been paid), `{{invoice.due_date}}` (e.g. 4 Dec 2026) and `{{invoice.link}}` (the client's page to view and pay it). For a reminder series, make a few (0, 3 and 7 days). Checked by the jobs tick every few minutes.
- `{"type":"customer_replied","channel":"whatsapp","keywords":["price","fees"],"match":"contains"}`: an incoming message; channel `email`, `whatsapp` (Cloud API or QR) or null (either). `keywords` (up to 20; leave out or `[]` = every message) narrows it to messages with a keyword: `match` `contains` (default: one of them appears anywhere in the message, any case; "price" also matches "prices?") or `exact` (the whole message is one of them, like a WhatsApp "send YES" reply; any case, spaces and . ! ? at the end ignored). Use it for keyword auto-replies; someone already in the automation isn't started again until their run ends
- `{"type":"email_event","event":"clicked","source":"any"}`: the first time a contact opens an email (event `opened`) or clicks a link in it (`clicked`, which also counts as opened). Only emails sent with the built-in email service report this; a second open or click of the same email doesn't start it again. Some email apps open every email automatically, so prefer `clicked` for decisions. `source` picks which emails count (GHL's email event filters; inferred from the id you pass, so it can be left out):
  - `any` (default): every email, including automation and one-to-one emails.
  - `broadcast`: `broadcastId` = that broadcast's emails; null = any broadcast.
  - `workflow`: one automation's emails (`workflowId`, from list_workflows). `stepId` = only that "Send email" step (step ids from get_workflow); or pass `emailNumber` (1 = its first send_email step, counted top to bottom with If / else "yes" steps, then its "else if" branches' steps, then "no" steps), e.g. `{"type":"email_event","event":"opened","workflowId":"<id>","emailNumber":2}` for email 2 of a sequence. Neither = any email of that automation.
  - `template`: `templateId` (list_email_templates) = emails whose design started from that template: send_email steps built with `template_id`, and designed broadcasts started from it with "Start from a template". Editing the email afterwards still counts; a plain-text broadcast has no template.
  - Saved before `source` existed: only `broadcastId` (set = that broadcast, null = any email). These still work unchanged.
  - More events (GHL's email events): `bounced` (an email bounced for good: the address doesn't exist; soft bounces don't count), `complained` (marked as spam) — once per email, with the same `source` filters — and `unsubscribed` (the contact used the unsubscribe link in a marketing email, the first time; no email is known, so use `source` `any`). Emails to that address stop on their own; use these to tag the contact, ask for a new address on WhatsApp or tell the team.
- `{"type":"contact_created"}`
- `{"type":"document_status_changed","kind":"invoice","status":"paid"}`: a proposal, estimate, contract or invoice of a contact sent, viewed, accepted, declined, signed or paid (kind / status null = any; paid = the payment went through, also for an estimate or contract paid online)
- `{"type":"task_completed","assignedUserId":null}`: a task on a contact marked done (assignedUserId = only tasks assigned to that team member; null = anyone's)
- `{"type":"task_added","assignedUserId":null}`: a team member added a task on a contact (assignedUserId = only tasks assigned to that person; null = any). Tasks made by automations never count
- `{"type":"task_due","assignedUserId":null,"minutesBefore":60}`: an open task is due in minutesBefore minutes (0-10,080; 0 = when it's due), checked by the jobs tick, once per task and due time (a task moved to a new time starts it again; tasks more than a day past that moment are skipped). Steps can use `{{task.title}}`, `{{task.due}}` (in the account's time zone), `{{task.assignee}}` and `{{task.body}}`
- `{"type":"dnd_changed","channel":"whatsapp","to":"on"}`: Do not disturb turned on or off for a channel (channel: email \| whatsapp \| null = either; to: on \| off \| null = either way), by the team, a set_dnd step or an import
- `{"type":"note_added","keyword":"callback"}`: a team member added a note to a contact (keyword null = any note; notes written by the system or automations never count)
- `{"type":"contact_changed","field":"source","value":"Referral"}`: a contact field got a new value (GHL's "Contact changed"). `field` is `first_name`, `last_name`, `email`, `phone`, `company_name`, `source`, `owner_user_id` or a custom field's key; `value` null = any change, otherwise only that new value (any case; one of a multi-choice field's choices counts; a checkbox is `yes` / `no`; the owner is a team member's user id). Changes only, not new contacts. Someone whose run is still going isn't started again, so an automation changing the field it watches doesn't loop
- `{"type":"object_record","objectId":"<custom object id>","event":"changed","field":"premium"}`: GHL's custom object triggers (list_custom_objects; objectId null = any object). `event` `added`: a record was linked to the contact (created with the contact, imported with a contact email / phone column, or linked later); `changed`: a record linked to the contact got a new name or field values, for every linked contact (`field` = only that field's key, `$name` = the record's name, null = any change; saving the same values starts nothing). Steps can use `{{record.name}}`, `{{record.object}}` and `{{record.<field key>}}` (the contact's most recently linked or changed record of that object; numbers in Indian grouping, lists joined with commas). Migration 0824 (`app.object_record_enroll`, row triggers on `custom_object_record_contacts` and `custom_object_records`, `app.workflow_record_context`)
- `{"type":"appointment_booked","calendarIds":[]}`
- `{"type":"appointment_cancelled","calendarIds":[]}`: a booked appointment cancelled (by the team, the visitor's manage link or the API; an unpaid hold that lapses doesn't count)
- `{"type":"appointment_rescheduled","calendarIds":[]}`: a booked appointment moved to another time (also when moved in the connected Google / Outlook calendar)
- `{"type":"course_completed","courseId":null}`: the student finished every lesson of the course (null = any course)
- `{"type":"lesson_completed","courseId":null}`: the student marked a lesson of the course done (each lesson; null = any course)
- `{"type":"quiz_submitted","courseId":null,"result":"failed"}`: the student handed in a lesson quiz (each attempt; courseId null = any course; result passed \| failed \| null = either). Steps can use `{{quiz.score}}` (percent right), `{{quiz.result}}` (passed / failed), `{{quiz.lesson}}` and `{{quiz.course}}` (the contact's latest attempt)
- `{"type":"assignment_submitted","courseId":null}`: the student handed in a lesson's assignment, or handed it in again after the team asked for changes (null = any course). Steps can use `{{assignment.lesson}}`, `{{assignment.course}}`, `{{assignment.result}}` and `{{assignment.feedback}}` (docs/COURSES.md "When an answer comes in")
- `{"type":"assignment_reviewed","courseId":null,"result":"changes"}`: the team approved the student's answer or asked for changes (result approved \| changes \| null = either); the same `{{assignment.*}}`
- `{"type":"course_started","courseId":null}`: the student opened the course in the portal for the first time
- `{"type":"course_access_granted","courseId":null}`: the contact got access to the course (added by the team, an automation, a payment or a bundle, or given back after it was removed)
- `{"type":"course_access_removed","courseId":null}`: the contact's access was removed (by the team, a "Remove course access" step, a refund or an ended subscription; deleting the contact or the course doesn't count)
- `{"type":"community_access_granted","communityId":null}` / `{"type":"community_access_removed","communityId":null}`: the same for a community (list_communities; null = any community)
- `{"type":"portal_login"}`: the student signed in to the student portal (each sign-in: the emailed link or Google)
- `{"type":"member_inactive","courseId":null,"days":14}`: a member (with access to the course; null = any member) hasn't loaded a portal page, finished a lesson or watched a video for `days` days (1–365). Getting access counts as activity. Once per quiet spell; checked every few minutes. Team members never count
- `{"type":"lesson_watched","courseId":null,"percent":50}`: a member has watched `percent` (1–100) of a lesson's video (parts they played, not skipped), once per lesson
- `{"type":"level_reached","level":3}`: a member's community points reach level 2–9 (the leaderboard's levels: post 2 points, comment 1, like received 1, finished lesson 1). Once per member; only levels reached while the automation is on. Checked every few minutes
- `{"type":"review_rated","minRating":1,"maxRating":3}`: the contact rated you in a review request (request_review step or Reputation): they picked between minRating and maxRating stars (1–5) on the private rating page; once per request. Use 1–3 to tell the team about an unhappy customer, 4–5 to thank them
- `{"type":"whatsapp_group_message"}`: someone wrote in a WhatsApp group that's turned on (Conversations → Channels → a WhatsApp (QR) number → Groups). The group is the contact (no phone or email; tagged `wa group`); the message text starts with who wrote it. Messages in a group don't stop the group's automations and don't count as "Customer replied"
- `{"type":"review_link_clicked"}`: the contact went on from a review request to your review site (Google…), once per request
- `{"type":"order_paid","productIds":["<product id>"]}`
- `{"type":"webinar_registered","webinarIds":[]}`
- `{"type":"webinar_watch_minutes","webinarIds":[],"minutes":30}`
- `{"type":"trigger_link_clicked","linkId":"<link id>"}`
- `{"type":"page_visited","pageId":"<page id>"}`: a known contact opened a published funnel or website page (`pageId`
  null = any page); see "Visited a page" below
- `{"type":"website_form_submitted"}`
- `{"type":"date_reminder","field":"birthday","offsetDays":0,"annual":true,"hour":9}`
- `{"type":"schedule","frequency":"weekly","weekdays":["mon","thu"],"dayOfMonth":1,"time":"09:00","tags":["newsletter"]}`: GHL's "Scheduler". Starts on a schedule in the account's time zone: `daily`, `weekly` on the `weekdays` (mon-sun, at least one) or `monthly` on `dayOfMonth` (1-31; the month's last day when it's shorter), at `time` (HH:MM, 24-hour). Runs for every contact with any of the `tags` (not case sensitive; [] = every contact), once per contact per scheduled time, from the jobs tick (big lists over a few minutes). Someone still in an earlier run joins when it ends, if that's within 6 hours of the time
- `{"type":"lead_score_reached","score":50}`: the contact's lead score rises to the level or past it (only when it
  goes up through it: a score that was already above, or falls, doesn't start it)
- `{"type":"inbound_webhook"}`: another app posts to the workflow's own URL (see "Inbound webhook" below)

Empty id lists mean any form, calendar, product or webinar. The single-id key (`formId`, …) can be left out.

### Visited a page

GHL's "Funnel / website page view" trigger. The page's tracker reports each view (`/api/track/view`, the signed page
token), and `app.page_visited` (server only, migration 0615) counts it for funnel stats as before. On the visitor's
**first view of that page in the day** (the account's time zone) it looks for the contact whose "Visitor id" tracking
field is this browser's first-party id (`_asr_vid`, saved on the contact each time they fill in a form, book or buy;
the latest browser's id since 0848, the first one is kept in "First visitor id") and starts the account's active "Visited a page" automations for that page or any page.
Visitors we don't know yet (no form, booking or order from this browser), drafts and other accounts' contacts never
start anything. A contact already running the automation isn't started again; the next day's first view can start it
again once the run is over. The builder's page list shows the account's published pages.

### Recipes

GHL's workflow recipes. The **New workflow** dialog has **Start from**: a blank workflow (the default) or one of the
recipes in `packages/core/src/workflow-recipes.ts`: new lead follow-up, review after an appointment, thank you after a
purchase, abandoned checkout, missed appointment, failed subscription payment, course completed and visited the sales
page. A recipe fills in the new workflow's trigger, steps and exit goals (`applyWorkflowRecipe`, through the normal
save checks) and the workflow stays a draft: the team picks the form, product or page, edits the emails (they use merge
fields like `{{contact.first_name | there}}` and `{{location.name}}`, and go from the account's own email) and turns it
on. Recipes don't need anything stored. The AI connector builds workflows step by step (`create_workflow`), so it has no
recipe argument.

### Build with AI

**Build with AI** on the Automations page (admins) writes an automation from a description, like GoHighLevel's Workflow AI builder. For example: "When someone fills in the free consultation form, send a WhatsApp welcome, an email the next day, and if they haven't booked after 3 days, create a task to call them."

- The account's AI (its own key under Settings → AI, billed to the client) gets the trigger and step reference the MCP tools use. It also gets the account's own forms, calendars, products, courses, communities, webinars, pages and pipelines with their ids (up to 40 of each, read as the person, RLS). It answers with the trigger, steps and exit goals as JSON.
- The answer goes through the same checks as `create_workflow` (`checkTrigger`, `checkWorkflowSteps`, `checkExitGoals`). Ids that aren't in the account's list are refused. So are steps that delete data, call outside services or need people or workflows picked: `delete_contact`, `webhook`, `custom_webhook`, `meta_event`, `start_workflow`, `end_workflow`, `assign_owner`, `go_to`. The inbound webhook trigger is refused too. Emails are plain text. If the first answer doesn't pass, the AI gets the problems and one more try. After that the person is told to describe it differently.
- It's saved as a **draft** in the chosen folder and opens in the builder with a "Built with AI" note: the AI's summary and a reminder to check every message and fill in anything in [square brackets]. Nothing runs until it's turned on. Saving keeps a version like any save.
- Each try counts as one AI request against the plan's monthly AI requests, recorded with feature `workflow_builder`. Code: `packages/core/src/workflow-ai.ts` (`loadWorkflowCatalog`, `buildWorkflowWithAi`) and `buildWorkflowWithAiAction`.

### Inbound webhook

The "Inbound webhook" trigger gives the workflow its own secret URL, `https://<app domain>/api/hooks/workflows/<key>`,
made the first time it is saved with this trigger (the builder shows it with a copy button; `create_workflow` and
`update_workflow` return it as `webhook_url`). Zapier, Make, Pabbly, a website or another CRM sends a `POST` with
JSON (an object, or a one-item array) or form fields; query parameters work too. Up to 64 KB and 120 requests a minute.

- The contact is found or created from `email` / `phone` (also `contact_email`, `mobile`, `whatsapp`…) and the name
  fields (`name`, `full_name`, `first_name`, `last_name`). One of email or phone is required (otherwise 422).
- Nested objects are read one level deep: `{"contact": {"email": …}}` becomes `contact_email` and fills the contact;
  `data` and `fields` objects are read without a prefix. Field names are lowercased with `_` for spaces and symbols.
- Fields named like one of the account's contact custom fields (by key, e.g. `city`) fill that field.
- Every field (up to 60, 2,000 characters each) is kept on the run: use `{{webhook.<field>}}` in any step, e.g.
  `{{webhook.plan}}` or `{{webhook.utm_source}}`. A note on the contact lists what was received.
- The last request is shown in the builder with the tag for each field. While the automation is off every request
  is saved there (send a test before building the steps; nobody is enrolled until it is on); while it is on, at most
  one every 10 minutes.
- Answers: `200 {"ok":true,"started":true}` (or `"started":false` when the contact is already in the run or the
  automation is off), `404` unknown URL, `413` too large, `422` no email or phone, `429` too many requests.
- "Make a new URL" replaces the key; the old URL stops working at once. Anyone with the URL can add contacts, so
  keep it private.

### Exit goals

`appointment_booked`, `order_paid`, `replied`, `tag_added` (with `tag`), `form_submitted`.

`order_paid` ("Stop when they pay") in a funnel's workflow (e.g. W1 "Registered, payment not finished") is about the
funnel's own product (its `productId` / `offerProductId`, `app.workflow_goal_product`, migration 0874):
- Someone who already paid for that product (main product or order bump) and fills in the form again gets none of the
  reminders: before each run of an enrollment the runner asks `app.workflow_paid_goal` and ends the run there ("Goal
  reached: already paid"). Test runs don't check it.
- A payment for another product of the account doesn't stop it, neither before nor during the run; paying for the
  funnel's product during the run ends it as before.
- A workflow outside a funnel (no product known) keeps "any payment ends the run", with no check of earlier payments.

### Allow re-entry

On by default: a contact can go through an automation again each time its trigger fires (never twice at the same time).
Turned off ("Contacts can go through it more than once" under "Stop early when…" in the builder, `allow_reentry: false`
in `create_workflow` / `update_workflow`), a contact who already went through it once, whatever the outcome (finished,
stopped early, removed, failed or still in it), isn't started again. Test runs don't count and aren't blocked. The
database enforces it on every way in (`app.skip_repeat_enrollment`, a BEFORE INSERT trigger on `workflow_enrollments`,
migration 0827), so triggers, "Add to workflow", inbound webhooks and bulk adds all follow it.

### Time window

Off by default. Turned on ("Only send messages in a time window" in the builder's **Time window** card, `send_window:
{ days: ["mon", …], from: "09:00", to: "18:00" }` in `create_workflow` / `update_workflow`; `null` turns it off), the
automation's email and WhatsApp steps (`send_email`, `send_whatsapp`, `send_whatsapp_template`, in branches too) only
send on those days between those times, in the client account's time zone. A message step reached outside the window
waits until it next opens (logged as "outside the time window, waits until …"), then sends and the run carries on; one
opening within the minute sends straight away. Other steps (tags, deals, waits, webhooks…) aren't held back, and test
runs send at once. Unlike the "Wait for a time window" step, it covers every message in the automation without adding a
step before each one. The runner reads it with `app.workflow_send_window` (migrations 0829 column, 0830 function).

## WhatsApp templates (Cloud API)

| Tool | What it does |
|---|---|
| `list_whatsapp_templates` | Every template with its review status (`draft`, `pending` = in review, `approved`, `rejected` with the reason, `paused`, `disabled`), variables and the automation step that sends it. `refresh: true` (admins) first brings in every template and status from Meta. `approved_only` narrows the list. Each template has `folder_id` and `folder` (its path on the templates page, e.g. `"Offers / Diwali"`; null = the top level), and `folders` lists every folder with its counts; `folder` (a path, case ignored) narrows to that folder and its subfolders, `""` to templates in no folder. Folders only organise the app; nothing changes at Meta. |
| `get_whatsapp_template` | One template, with the same details. |
| `create_whatsapp_template` | Saves the template as a draft (RLS: admins), then submits it to Meta through the client's connected WhatsApp Business Account (`submit: false` keeps the draft). If Meta refuses it, the reply carries `submit_error` and the draft stays to fix in the app. |

Meta's rules are checked first (`templateInput`):
- lowercase names with underscores;
- body up to 1,024 characters with `{{1}}`, `{{2}}`… in order, not at the very start or end, with a sample
  for each in `body_examples`;
- header up to 60 characters with at most `{{1}}` (and `header_example`);
- footer up to 60 characters, no variables;
- up to 10 buttons: at most 2 link buttons and 1 call button.

The review result arrives by Meta's webhook (`message_template_status_update`) or a refresh.

Sending to Meta uses the client's saved token with the service role, after the admin check, exactly as the
Templates page does (`submitTemplate`, `refreshTemplates`). The token is never returned. Tests replace these
calls, so CI never reaches Meta.
