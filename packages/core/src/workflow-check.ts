import { z } from "zod";
import { UserFacingError } from "./errors";
import { allSteps, exitGoalSchema, simpleStepSchema, STEP_TYPES, stepSchema, triggerSchema, TRIGGER_TYPES, type ExitGoal, type WorkflowStep, type WorkflowTrigger } from "./workflow-schema";

/**
 * Checking workflow JSON written by an AI app (MCP create_workflow / update_workflow) step by step,
 * with errors that name the step, its type and the field, and the JSON reference the tools show.
 */

/** One example per step type, as stored (ids are added when missing). */
export const STEP_EXAMPLES: Record<keyof typeof STEP_TYPES, Record<string, unknown>> = {
  wait: { type: "wait", amount: 2, unit: "days" },
  wait_event: { type: "wait_event", amount: 1, unit: "hours", when: "before", source: "webinar", ref: "", ifPassed: "skip_messages" },
  wait_window: { type: "wait_window", days: ["mon", "tue", "wed", "thu", "fri"], from: "09:00", to: "18:00" },
  wait_until: { type: "wait_until", condition: "replied", amount: 2, unit: "days" },
  register_webinar: { type: "register_webinar", webinarId: "<webinar id>" },
  send_email: { type: "send_email", subject: "Your seat is confirmed, {{contact.first_name}}", text: "Plain text email…", preheader: "Preview text in the inbox" },
  send_whatsapp: { type: "send_whatsapp", channel: "qr", body: "Hi {{contact.first_name}}, …" },
  send_whatsapp_template: { type: "send_whatsapp_template", template: "masterclass_reminder", language: "en", params: ["{{contact.first_name}}", "7 pm"] },
  add_tag: { type: "add_tag", tag: "registered" },
  remove_tag: { type: "remove_tag", tag: "cold" },
  create_opportunity: { type: "create_opportunity", pipelineId: "<pipeline id>", stageId: "<stage id>", title: "{{contact.name}}", value: 0 },
  move_opportunity: { type: "move_opportunity", pipelineId: "<pipeline id>", stageId: "<stage id>", createIfMissing: true, title: "{{contact.name}}", forwardOnly: true, markWon: false },
  remove_opportunity: { type: "remove_opportunity", pipelineId: "", all: false, openOnly: true },
  set_opportunity_status: { type: "set_opportunity_status", pipelineId: "<pipeline id or empty for any>", status: "won" },
  update_opportunity: { type: "update_opportunity", pipelineId: "", openOnly: true, title: "", value: "{{webhook.amount}}", valueMode: "add", owner: "keep", userId: "" },
  update_field: { type: "update_field", field: "city", value: "{{webhook.city}}" },
  number_math: { type: "number_math", field: "visits", op: "add", amount: "1" },
  update_appointment: { type: "update_appointment", status: "no_show", calendarIds: [] },
  formatter: { type: "formatter", action: "date_format", input: "{{contact.date_of_birth}}", option: "d MMMM yyyy", field: "" },
  assign_owner: { type: "assign_owner", userIds: ["<user id>"], keepExisting: true },
  remove_owner: { type: "remove_owner" },
  delete_contact: { type: "delete_contact" },
  edit_conversation: { type: "edit_conversation", action: "unread" },
  set_conversation_ai: { type: "set_conversation_ai", on: false },
  set_dnd: { type: "set_dnd", channels: ["whatsapp"], on: true },
  add_note: { type: "add_note", body: "Came in from the {{contact.source}} form" },
  create_task: { type: "create_task", title: "Call {{contact.first_name}}", body: "", dueAmount: 1, dueUnit: "days", assignTo: "owner" },
  manual_action: { type: "manual_action", kind: "call", title: "Call {{contact.first_name}} about the masterclass", instructions: "Ask if they have questions; offer the 1:1 call.", assignTo: "owner" },
  notify_team: { type: "notify_team", to: "admins", recipients: ["admins", "host"], subject: "New booking: {{contact.name}}", body: "{{appointment.date}} at {{appointment.time}}", includeLead: true },
  grant_course: { type: "grant_course", courseId: "<course id>" },
  grant_community: { type: "grant_community", communityId: "<community id>" },
  revoke_course: { type: "revoke_course", courseId: "<course id>" },
  revoke_community: { type: "revoke_community", communityId: "<community id>" },
  request_review: { type: "request_review", channel: "whatsapp_qr" },
  adjust_score: { type: "adjust_score", mode: "add", amount: 10 },
  stop_if: { type: "stop_if", condition: "has_tag", tag: "buyer" },
  start_workflow: { type: "start_workflow", workflowId: "<workflow id>" },
  end_workflow: { type: "end_workflow", workflowId: "<workflow id>" },
  update_custom_value: { type: "update_custom_value", key: "next_webinar_date", value: "{{webhook.date}}" },
  save_object_record: { type: "save_object_record", objectId: "3f2a8c1e-9b7d-4e6f-a1b2-c3d4e5f60718", mode: "update", name: "{{webhook.policy_number}}", values: [{ key: "premium", value: "{{webhook.premium}}" }] },
  ai_prompt: { type: "ai_prompt", prompt: "Summarise this enquiry in one line: {{webhook.message}}", saveTo: "field", target: "enquiry_summary" },
  drip: { type: "drip", batchSize: 50, every: 1, unit: "hours" },
  go_to: { type: "go_to", stepId: "<id of a main step>", times: 3 },
  goal: { type: "goal", goal: "appointment_booked", tag: "", ifNotMet: "continue" },
  if_else: { type: "if_else", condition: "has_tag", tag: "vip", yes: [{ type: "add_tag", tag: "priority" }], no: [{ type: "wait", amount: 1, unit: "days" }] },
  webhook: { type: "webhook", url: "https://hooks.example.com/lead", secret: "" },
  custom_webhook: {
    type: "custom_webhook",
    method: "POST",
    url: "https://api.example.com/v1/leads?source={{contact.source}}",
    headers: [{ key: "Authorization", value: "Bearer <their API key>" }],
    contentType: "json",
    body: '{"email": "{{contact.email}}", "name": "{{contact.name}}"}',
    saveTo: [{ path: "data.id", field: "crm_id" }],
  },
  meta_event: { type: "meta_event", datasetId: "", event: "Lead", actionSource: "auto", value: "", currency: "INR" },
  social_reply_comment: { type: "social_reply_comment", body: "Thanks {{contact.first_name}}! Sent you a DM 🙂" },
  social_private_reply: { type: "social_private_reply", body: "Hi {{contact.first_name}}, here's the link you asked for: …" },
  social_send_dm: { type: "social_send_dm", body: "Hi {{contact.first_name}}, …" },
};

/** Field notes per step type (what the examples don't show). */
export const STEP_NOTES: Partial<Record<keyof typeof STEP_TYPES, string>> = {
  wait: "unit: minutes | hours | days; amount 1-365.",
  wait_event:
    "when: before | after | day_of (at time 'HH:MM', default 09:00, in timezone, default the account's, on that day); source: webinar | appointment | custom_value (ref = its key) | date (ref = ISO date-time with its offset; for day_of a date, YYYY-MM-DD, and only time decides when that day) | funnel (the funnel's event start); ifPassed: skip | skip_messages.",
  wait_until:
    "Carries on as soon as the contact replies, books, pays, has the tag, opens or clicks a link in this workflow's email (condition: replied | booked | paid | has_tag (tag) | opened | clicked (stepId = the send_email step's id; '' = any email this run sent); counted from when this step began), or once amount / unit has passed, whichever is first. Checked every few minutes. Follow it with an if_else on the same condition to treat the two outcomes differently.",
  wait_window: "Carries on only inside the window (days: mon | tue | wed | thu | fri | sat | sun; from / to 'HH:MM', to may be '24:00') in the client account's time zone: straight on when inside, else waits until it next opens. E.g. before a sales WhatsApp, so it doesn't go out at night.",
  send_email: "One of template_id (an email template), html (custom HTML), blocks (a block design) or text (plain). preheader: the inbox preview text (for text emails the email is sent as a simple design so it shows).",
  send_whatsapp:
    "channel qr: free text through a linked WhatsApp (QR) number, any time (body); qrFrom: auto (the conversation's number, then the contact owner's, then the default) | owner (the contact owner's number) | closer (the booked closer's number: the team member the contact's appointment is assigned to, else the calendar's owner; the appointment that started the run, else the next upcoming one, else the latest; then the contact owner's) | a number's id (list_whatsapp_numbers). channel api: the official Cloud API, either an approved template (template = its name, language, params for {{1}}, {{2}}…, header for a header variable, urlButtons [{ index, param }] for link buttons ending in {{1}}) or free text in body (only within 24 hours of the contact's last message).",
  send_whatsapp_template: "Older form of send_whatsapp with channel api + template; params fill {{1}}, {{2}}… in order. list_whatsapp_templates shows each approved template's variables.",
  if_else:
    "condition: has_tag | missing_tag (tag), booked, paid, replied, has_email, has_phone, field_equals (field, value), field_not_empty (field), field_at_least (field, value), field_contains (field, value), dnd_on (field: email | whatsapp | any), in_stage (field = a stage id: an open deal in that stage), has_course (field = a course id: access right now), has_community (field = a community id: a member right now), deal_status (field = a pipeline id or '' for any, value = open | won | lost | abandoned: they have a deal with that status), opened_email | clicked_email (field = a send_email step id of this workflow, '' = any: they opened / clicked a link in an email this run sent; built-in email only, a click counts as an open), random (value = the percent 1-99 that goes down yes, e.g. '50' for an A/B test); yes / no: lists of steps (no if_else inside). branches (optional, up to 8): else-if branches [{ id, condition, tag, field, value, steps }] with the same condition fields, checked in order when the main condition is false; the first that matches runs its steps, no runs when none does (e.g. lead_score at least 80 → yes, else if at least 40 → nurture, no → cold). field: first_name, last_name, email, phone, company_name, source, lead_score or a contact custom field key.",
  adjust_score: "mode: add | subtract | set; amount: a whole number 0-100000. The lead score can go below 0. Use the lead_score_reached trigger or an if_else with field lead_score to act on it.",
  stop_if: "condition: booked | paid | replied | has_tag | missing_tag (tag).",
  start_workflow: "Starts the contact in another active workflow of the account (list_workflows); this one carries on. Skipped if they're already in it, it isn't active, or workflows have started each other 5 times in a row.",
  end_workflow: "Ends the contact's run of that workflow; workflowId '' ends every other workflow they're in (never this one).",
  save_object_record:
    "Saves a custom object record for the contact (list_custom_objects for the object id and field keys). mode update: changes the contact's latest linked record of that object, or adds one when they have none; create: always adds one. name (merge fields) is the record's name: needed to add one, kept on an update when it comes out empty. values: [{ key, value }] by field key with merge fields (an empty result leaves the field alone; each value must fit the field: numbers, dates YYYY-MM-DD, one of a dropdown's choices…). The record is linked to the contact, which starts object_record (added) workflows; changes start object_record (changed) ones. Skipped with the reason when a value doesn't fit or there's no name for a new record.",
  update_custom_value:
    "Sets one of the client account's custom values (key as in {{custom_values.<key>}}; shared by every contact, so later messages to anyone use it). value takes merge fields, up to 5,000 characters. Skipped when the account has no custom value with that key (create it first).",
  ai_prompt:
    "Asks the client account's own AI (its key under Settings → AI, or its agency's; billed to the client, counted in the plan's AI requests) the prompt, with merge fields filled in (up to 4,000 characters). The answer is {{ai.answer}} in later steps of this run (e.g. a send_email body or an if_else). saveTo: none | field (target = a contact field key: first_name, last_name, company_name, source or a custom field key; checked against its type) | custom_value (target = the custom value key). Skipped, and the run carries on, with no AI key, at the AI limit or when the AI fails. Ask for plain text and say how long.",
  update_appointment:
    "Changes the status of the contact's appointment, as the team can: status completed (showed) | no_show apply to the latest booked appointment that has started (last 30 days); cancelled to the next upcoming booked one (and removes it from the connected Google / Outlook calendar). calendarIds: only these calendars ([] = any, or the calendars an appointment trigger is narrowed to). Starts appointment_completed / appointment_no_show / appointment_cancelled workflows. Skipped when there's no such appointment. E.g. appointment_booked → wait_event (after, 1 hour, source appointment) → if_else … → update_appointment no_show.",
  formatter:
    "Formats input (merge fields allowed) with action: upper | lower | title (capitalise each word) | trim (remove extra spaces) | first_word | replace (option = text to find, option2 = replace with) | truncate (option = characters to keep) | number_format (option = decimals 0-6; Indian commas 1,23,456) | currency (option = currency code, default INR: ₹1,999.00) | round (option = decimals) | date_format (option: 'd MMM yyyy' (4 Dec 2026) | 'd MMMM yyyy' | 'dd/MM/yyyy' | 'MM/dd/yyyy' | 'yyyy-MM-dd' | 'EEEE' (Friday) | 'EEEE, d MMMM') | date_add (option = whole number, negative takes away; option2 = days | weeks | months; gives yyyy-MM-dd). Dates may be 2026-12-04, 04/12/2026 (day first), 4 Dec 2026 or a date-time. The result is {{formatter.result}} in later steps of the run; field (a contact field key) also saves it there. Skipped when the input isn't a number / date.",
  drip:
    "Lets contacts through in batches (GHL's Drip mode): at most batchSize (1-100000) contacts every `every` (1-720) unit (minutes | hours | days). The first batch goes straight on; later contacts wait for the next free batch, then carry on. Batches are counted per step, across all runs of this workflow.",
  goal:
    "Goal event (main steps only, not inside an If / else): when the contact reaches the goal (appointment_booked, order_paid, replied, form_submitted, or tag_added with tag) while on an earlier step, waits included, they jump here and go on from the next step. Reached the normal way without the goal, ifNotMet decides: continue (go on), wait (wait here until they reach it), end (end the run). E.g. send_email → wait 2 days → send_email → goal appointment_booked → send_whatsapp \"see you soon\".",
  go_to:
    "Jumps to a main (top-level) step of this workflow, back to repeat steps or ahead; give that step an id (e.g. \"id\":\"follow_up\") and use it as stepId. times 1-100: how often per run, then it carries on with the next step. Put a wait in the loop, e.g. wait 1 day → send_email → go_to (times 3) for three daily reminders.",
  notify_team:
    "Tells the team about this contact, one message per person. recipients (any of admins | host (the appointment's host: the assigned closer, round robin included) | owner (the contact's owner) | members (userIds: team member ids) | emails (emails: comma-separated addresses, up to 10)); without recipients, to: admins | emails works as before. Also phones (phones: comma-separated WhatsApp numbers with country code, up to 10). channel: email (default) | whatsapp | both. WhatsApp goes to the phone on each person's My profile (list_account_people shows who has one; set_team_member_phone adds it) and never creates contacts or conversations. whatsappVia: qr (default; a number linked by QR code, normal messages: the body) | api (the official WhatsApp API). whatsappNumber: \"default\" or a QR number's id (list_whatsapp_numbers); the API has one number. whatsappBackup: none (default) | qr | api: the other kind, used only when set here and whatsappVia isn't connected or fails. For api: template (approved name, list_whatsapp_templates), language, params (values for {{1}}, {{2}}…, merge fields allowed), header, urlButtons ([{index, param}]); without a template the body goes as free text, only to people who messaged the API number in the last 24 hours, so pick a template. includeLead: true adds the lead's name, email, phone, appointment and answers. Merge fields: {{recipient.first_name}} (the team member it goes to, e.g. Hi {{recipient.first_name}}), {{lead.details}} (all the lead's details), {{lead.link}} (opens the contact), {{appointment.date}}, {{appointment.time}}, {{appointment.start_time}}, {{appointment.calendar_name}}, {{appointment.host_name}}, {{appointment.meeting_link}}, {{appointment.status}} (the appointment the run is about; times in the host's time zone from My profile, else the calendar's, else the account's), {{form.name}}, {{form.answers}}. People with no email or no phone number are skipped, and the run log names them and why each WhatsApp didn't go.",
  move_opportunity:
    "Moves the contact's latest deal in the pipeline to the stage (createIfMissing: makes one there if they have none; title: the new deal's name, merge fields allowed). forwardOnly (default true; send false to allow moving back, e.g. booking again after a no-show) = a deal already in a later stage (board order) stays there, so a registration step never pulls a paid buyer back; a lost deal always moves. markWon: true = also mark the deal won (use it when the paid stage isn't named \"Won\"). In an Order paid workflow the deal also gets the order's amount, and a stage named \"Won\" marks it won.",
  remove_opportunity: "Deletes the contact's latest deal in the pipeline (pipelineId '' = any), or all of them (all: true, up to 50); openOnly: true = only open deals. Skipped when there's none. Can't be undone.",
  set_opportunity_status: "status: open | won | lost | abandoned (lostReason for lost); applies to the contact's latest deal in the pipeline.",
  update_field:
    "field: first_name, last_name, company_name, source or a contact custom field key (list_custom_fields). value: text with merge fields, turned into the field's type (numbers, yes / no, 30/11/2026, choices by name, several choices comma-separated); empty clears it. {{right_now.date}} is today in the client account's time zone.",
  manual_action: "kind: call | whatsapp | email | other. Adds it to Contacts → Manual actions and waits there until someone marks it done or skips it (no time limit; a test run skips it). assignTo: owner | user (userId from list_team) | none (anyone on the team).",
  create_task: "dueAmount 0 = no due time; dueUnit: minutes | hours | days (after the step runs); assignTo: owner (the contact's owner) | user (userId from list_team) | none.",
  assign_owner: "userIds: people on the account's team (list_team); with several, whoever owns the fewest contacts. keepExisting: leave an existing owner alone.",
  request_review: "channel: email | whatsapp_qr | whatsapp.",
  remove_owner: "Clears the contact's owner; skipped when they have none.",
  delete_contact:
    "Deletes the contact for good (with their deals, notes, tasks and conversations) and ends the run; their other automation runs stop too. Can't be undone. Must be the last step (of the workflow, or of its If / else branch). Only people who can delete contacts can save it.",
  set_conversation_ai: "on: false stops the AI replying in the contact's conversation (Conversations → AI replies), true lets it reply again (its reply count starts over); skipped when they have no conversation yet or it already is.",
  edit_conversation: "action: read | unread | star | unstar | close | open, on the contact's conversation; skipped when they have none yet or it's already so.",
  set_dnd: "channels: email and / or whatsapp (WhatsApp covers the Cloud API and QR numbers); on: true turns Do not disturb on (nothing is sent there, by people, automations or broadcasts), false turns it off. A note on the contact says which automation did it.",
  meta_event: "datasetId '' uses the funnel's dataset; event: a standard event (Lead, Purchase, CompleteRegistration, Schedule…) or a custom name; a Purchase needs value.",
  social_reply_comment: "A public reply under the Facebook / Instagram comment that started the run (social_comment or social_comment_keyword triggers).",
  social_private_reply: "A DM answering the comment that started the run: once per comment, within 7 days of it (Meta's rule); skipped otherwise.",
  social_send_dm: "Messenger / Instagram DM, only within 24 hours of the contact's last message to the account (no cold DMs); skipped otherwise.",
};

/** One example per trigger type ([] = any form / calendar / product / webinar). */
export const TRIGGER_EXAMPLES = [
  { type: "form_submitted", formIds: ["<form id>"] },
  { type: "tag_added", tag: "lead" },
  { type: "tag_removed", tag: "lead" },
  { type: "opportunity_stage_changed", pipelineId: "<pipeline id or null>", stageId: "<stage id or null>" },
  { type: "opportunity_status_changed", pipelineId: "<pipeline id or null>", status: "won" },
  { type: "checkout_abandoned", productId: null, minutes: 60 },
  { type: "invoice_overdue", days: 3 },
  { type: "opportunity_stale", pipelineId: "<pipeline id or null>", stageId: "<stage id or null>", days: 14 },
  { type: "document_status_changed", kind: "invoice", status: "paid" },
  { type: "task_completed", assignedUserId: null },
  { type: "task_added", assignedUserId: null },
  { type: "task_due", assignedUserId: null, minutesBefore: 60 },
  { type: "dnd_changed", channel: "whatsapp", to: "on" },
  { type: "note_added", keyword: "callback" },
  { type: "contact_changed", field: "source", value: "Referral" },
  { type: "customer_replied", channel: "whatsapp" },
  { type: "customer_replied", channel: "whatsapp", keywords: ["price", "fees"], match: "contains" },
  { type: "email_event", event: "clicked", source: "any" },
  { type: "contact_created" },
  { type: "appointment_booked", calendarIds: [] },
  { type: "appointment_cancelled", calendarIds: [] },
  { type: "appointment_rescheduled", calendarIds: [] },
  { type: "course_completed", courseId: "<course id or null>" },
  { type: "lesson_completed", courseId: "<course id or null>" },
  { type: "course_started", courseId: null },
  { type: "course_access_granted", courseId: "<course id or null>" },
  { type: "course_access_removed", courseId: null },
  { type: "community_access_granted", communityId: "<community id or null>" },
  { type: "community_access_removed", communityId: null },
  { type: "portal_login" },
  { type: "member_inactive", courseId: null, days: 14 },
  { type: "lesson_watched", courseId: "<course id or null>", percent: 50 },
  { type: "level_reached", level: 3 },
  { type: "review_rated", minRating: 1, maxRating: 3 },
  { type: "review_link_clicked" },
  { type: "whatsapp_group_message" },
  { type: "order_paid", productIds: ["<product id>"] },
  { type: "webinar_registered", webinarIds: [] },
  { type: "webinar_watch_minutes", webinarIds: [], minutes: 30 },
  { type: "trigger_link_clicked", linkId: "<link id>" },
  { type: "page_visited", pageId: "<page id>" },
  { type: "object_record", objectId: null, event: "changed", field: "premium" },
  { type: "inbound_webhook" },
  { type: "lead_score_reached", score: 50 },
  { type: "website_form_submitted" },
  { type: "quiz_submitted", courseId: null, result: "failed" },
  { type: "assignment_submitted", courseId: "<course id or null>" },
  { type: "assignment_reviewed", courseId: null, result: "changes" },
  { type: "date_reminder", field: "birthday", offsetDays: 0, annual: true, hour: 9 },
  { type: "schedule", frequency: "weekly", weekdays: ["mon", "thu"], dayOfMonth: 1, time: "09:00", tags: ["newsletter"] },
  { type: "social_comment", platform: null, accountId: null, postIds: [] },
  { type: "social_comment_keyword", platform: "instagram", accountId: null, postIds: ["17895695668004550"], keywords: ["guide", "link"] },
  { type: "social_dm", platform: null, accountId: null },
  { type: "instagram_story", accountId: null, kind: "story_mention" },
  { type: "facebook_lead_form", accountId: null, formIds: [] },
];

/** The step reference shown by the MCP tools. */
export function stepReference(): string {
  return (Object.keys(STEP_EXAMPLES) as (keyof typeof STEP_TYPES)[])
    .map((t) => `${t} (${STEP_TYPES[t]}): ${JSON.stringify(STEP_EXAMPLES[t])}${STEP_NOTES[t] ? ` — ${STEP_NOTES[t]}` : ""}`)
    .join("\n");
}

function issueText(issues: z.core.$ZodIssue[]): string {
  const i = issues[0]!;
  const path = i.path.filter((p) => typeof p === "string" || typeof p === "number").join(".");
  return `${path ? `${path}: ` : ""}${i.message}`;
}

const label = (s: unknown) => (s && typeof s === "object" && "type" in s ? String((s as { type: unknown }).type) : "no type");

/**
 * Checks each step (and the steps inside If / else branches) and returns them as stored, defaults
 * filled. Throws one error listing the problems, e.g. "Step 2 (send_whatsapp) template: …".
 */
export function checkWorkflowSteps(steps: unknown[]): WorkflowStep[] {
  const problems: string[] = [];
  const out: WorkflowStep[] = [];
  const check = (raw: unknown, where: string, nested: boolean): unknown => {
    const type = label(raw);
    if (!(type in STEP_TYPES)) {
      problems.push(`${where}: unknown step type "${type}". Types: ${Object.keys(STEP_TYPES).join(", ")}.`);
      return null;
    }
    if (type === "if_else") {
      if (nested) {
        problems.push(`${where}: an If / else can't go inside another one.`);
        return null;
      }
      const s = raw as { yes?: unknown; no?: unknown; branches?: unknown };
      const yes = (Array.isArray(s.yes) ? s.yes : []).map((x, i) => check(x, `${where} yes ${i + 1}`, true));
      const no = (Array.isArray(s.no) ? s.no : []).map((x, i) => check(x, `${where} no ${i + 1}`, true));
      const branches = (Array.isArray(s.branches) ? s.branches : []).map((b, k) => {
        const br = b && typeof b === "object" ? (b as { steps?: unknown }) : {};
        return { ...br, steps: (Array.isArray(br.steps) ? br.steps : []).map((x, i) => check(x, `${where} else if ${k + 1} step ${i + 1}`, true)) };
      });
      const r = stepSchema.safeParse({ ...(raw as object), yes, no, branches });
      if (!r.success) problems.push(`${where} (if_else) ${issueText(r.error.issues)}`);
      return r.success ? r.data : null;
    }
    const r = (nested ? simpleStepSchema : stepSchema).safeParse(raw);
    if (!r.success) problems.push(`${where} (${type}) ${issueText(r.error.issues)}`);
    return r.success ? r.data : null;
  };
  steps.forEach((s, i) => {
    const r = check(s, `Step ${i + 1}`, false);
    if (r) out.push(r as WorkflowStep);
  });
  if (problems.length) throw new UserFacingError(`Fix these steps: ${problems.slice(0, 5).join(" | ")}${problems.length > 5 ? ` (and ${problems.length - 5} more)` : ""}`);
  return out;
}

/** Checks a trigger, naming the trigger types when it's unknown. */
export function checkTrigger(raw: unknown): WorkflowTrigger {
  const type = label(raw);
  if (!(type in TRIGGER_TYPES)) throw new UserFacingError(`Unknown trigger type "${type}". Types: ${Object.keys(TRIGGER_TYPES).join(", ")}.`);
  // The single-id key (formId, calendarId, productId, webinarId, courseId, linkId, pageId) may be left out: null = any.
  const filled: Record<string, unknown> = { ...(raw as object) };
  for (const k of ["formId", "calendarId", "productId", "webinarId", "courseId", "communityId", "linkId", "pageId", "moduleNumber"]) if (!(k in filled)) filled[k] = null;
  const r = triggerSchema.safeParse(filled);
  if (!r.success) throw new UserFacingError(`Trigger (${type}) ${issueText(r.error.issues)}`);
  return r.data;
}

export function checkExitGoals(raw: unknown[]): ExitGoal[] {
  return raw.map((g, i) => {
    const r = exitGoalSchema.safeParse(g);
    if (!r.success) throw new UserFacingError(`Exit goal ${i + 1} (${label(g)}) ${issueText(r.error.issues)}. Goals: appointment_booked, order_paid, replied, tag_added (tag), form_submitted.`);
    return r.data;
  });
}

/** A workflow's step by id, also inside If / else branches (null: none). */
export function findStep(steps: WorkflowStep[], stepId: string): { step: WorkflowStep; nested: boolean } | null {
  const top = steps.find((s) => s.id === stepId);
  if (top) return { step: top, nested: false };
  const inside = allSteps(steps).find((s) => s.id === stepId);
  return inside ? { step: inside, nested: true } : null;
}

/**
 * Puts one changed step (same id) in the place of the old one, checked like any other step; every other step stays the
 * very same object. The step keeps its id and type: "Go to" steps, email triggers and running contacts point at it.
 */
export function replaceStep(steps: WorkflowStep[], stepId: string, next: Record<string, unknown>): WorkflowStep[] {
  const found = findStep(steps, stepId);
  if (!found) throw new UserFacingError(`No step with id "${stepId}" in this workflow. Its steps: ${allSteps(steps).map((s) => `${s.id} (${s.type})`).join(", ") || "none"}.`);
  if (next.type !== found.step.type) throw new UserFacingError(`Step "${stepId}" is a ${found.step.type} step; its type can't change. Use update_workflow to swap it for another kind of step.`);
  const [checked] = checkWorkflowSteps([{ ...next, id: stepId }]);
  // A field this kind of step doesn't have is a typo, not something to drop quietly.
  const unknown = Object.keys(next).filter((k) => next[k] !== undefined && !(k in checked!));
  if (unknown.length) throw new UserFacingError(`A ${found.step.type} step has no field ${unknown.map((k) => `"${k}"`).join(", ")}. Its fields: ${Object.keys(checked!).filter((k) => k !== "id" && k !== "type").join(", ")}.`);
  const swap = <T extends { id: string }>(list: T[]): T[] => list.map((s) => (s.id === stepId ? (checked as unknown as T) : s));
  if (!found.nested) return swap(steps);
  return steps.map((s) => {
    if (s.type !== "if_else" || ![...s.yes, ...s.no, ...(s.branches ?? []).flatMap((b) => b.steps)].some((x) => x.id === stepId)) return s;
    return { ...s, yes: swap(s.yes), no: swap(s.no), ...(s.branches ? { branches: s.branches.map((b) => ({ ...b, steps: swap(b.steps) })) } : {}) };
  });
}
