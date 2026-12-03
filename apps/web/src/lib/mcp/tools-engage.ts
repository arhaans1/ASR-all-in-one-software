import "server-only";
import {
  APPOINTMENT_STATUSES,
  bookAppointment,
  assignConversation,
  deliverMessage,
  getCalendar,
  getConversation,
  getWorkflow,
  listAppointments,
  listBroadcasts,
  listCalendars,
  listConversations,
  listForms,
  listMetaDatasets,
  listMetaEventLog,
  listSubmissions,
  listWorkflows,
  openConversation,
  queueMessage,
  setAppointmentStatus,
  setConversationStatus,
  setWorkflowStatus,
  STEP_TYPES,
  UserFacingError,
  workflowProgress,
} from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { z } from "zod";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/** Calendars and bookings, conversations, automations, forms and broadcasts. */
export function engageTools(tool: ToolFn, ctx: McpCtx) {
  // ── Calendars ──
  tool("list_calendars", "Booking calendars (also usable on pages as a booking section).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return (await ctx.as((tx) => listCalendars(tx, a.scope.subAccountId))).map((c) => ({ id: c.id, name: c.name, durationMinutes: c.durationMinutes, status: c.status, bookingUrl: `${ctx.origin}/book/${c.id}` }));
  }, { readOnly: true });

  tool(
    "list_appointments",
    "Appointments between two dates (default: the next 14 days), optionally for one calendar or contact.",
    { ...subArg, from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(), calendar_id: z.uuid().optional(), contact_id: z.uuid().optional() },
    async ({ sub_account_id, from, to, calendar_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const start = from ? new Date(from) : new Date();
      const end = to ? new Date(to) : new Date(start.getTime() + 14 * 86_400_000);
      return ctx.as((tx) => listAppointments(tx, a.scope.subAccountId, { from: start, to: end, calendarId: calendar_id, contactId: contact_id }));
    },
    { readOnly: true },
  );

  tool(
    "book_appointment",
    "Book a slot on an active calendar for someone (same rules as the public booking page: the slot must be free). The person gets the usual confirmation.",
    { ...subArg, calendar_id: z.uuid(), starts_at: z.iso.datetime({ offset: true }), name: z.string().min(1).max(120), email: z.email(), phone: z.string().max(40).default(""), notes: z.string().max(2000).default("") },
    async ({ sub_account_id, calendar_id, starts_at, name, email, phone, notes }) => {
      // The person must be able to see the calendar; then it books through the public booking path.
      const a = await ctx.account(sub_account_id);
      const cal = await ctx.as((tx) => getCalendar(tx, a.scope.subAccountId, calendar_id));
      if (!cal) throw new UserFacingError("No calendar with that id in this client account.");
      // Paid calendars confirm a booking only once the visitor pays on the booking page.
      if (cal.productId) throw new UserFacingError("This calendar takes payment for bookings. Send the person the booking page link instead.");
      return withAnon(getDatabase(), (tx) => bookAppointment(tx, calendar_id, { startsAt: starts_at, name, email, phone, notes }));
    },
  );

  tool(
    "set_appointment_status",
    "Mark an appointment completed, no-show, cancelled or booked.",
    { ...subArg, appointment_id: z.uuid(), status: z.enum(APPOINTMENT_STATUSES) },
    async ({ sub_account_id, appointment_id, status }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => setAppointmentStatus(tx, a.scope.subAccountId, appointment_id, status));
      return { ok: true };
    },
  );

  // ── Conversations ──
  tool(
    "list_conversations",
    "Inbox threads (email, WhatsApp, notes), newest first, with who each is assigned to. Filter by open, closed, unread, mine (open and assigned to the signed-in user) or unassigned, or search.",
    { ...subArg, status: z.enum(["open", "closed", "unread", "mine", "unassigned"]).optional(), query: z.string().max(200).optional() },
    async ({ sub_account_id, status, query }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listConversations(tx, a.scope.subAccountId, { status, q: query, userId: a.scope.userId }));
    },
    { readOnly: true },
  );

  tool("get_conversation", "A thread's messages with channel, direction and delivery status.", { ...subArg, conversation_id: z.uuid() }, async ({ sub_account_id, conversation_id }) => {
    const a = await ctx.account(sub_account_id);
    const c = await ctx.as((tx) => getConversation(tx, a.scope.subAccountId, conversation_id));
    if (!c) throw new UserFacingError("No conversation with that id.");
    return c;
  }, { readOnly: true });

  tool(
    "send_message",
    "Send a message to a contact: email, WhatsApp (official API; free text only within 24 hours of their last message), WhatsApp QR (linked phone), or an internal note. Opens the thread if needed. Only send when the user asks.",
    {
      ...subArg,
      contact_id: z.uuid(),
      channel: z.enum(["email", "whatsapp", "whatsapp_qr", "note"]),
      body: z.string().max(10_000).default(""),
      subject: z.string().max(200).optional().describe("Email only"),
      template_id: z.uuid().optional().describe("WhatsApp API: an approved template id (works outside the 24-hour window)"),
      template_params: z.array(z.string().max(500)).max(20).default([]),
    },
    async ({ sub_account_id, contact_id, channel, body, subject, template_id, template_params }) => {
      const a = await ctx.account(sub_account_id);
      const conversationId = await ctx.as((tx) => openConversation(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, contact_id));
      const queued = await ctx.as((tx) => queueMessage(tx, a.scope, conversationId, { channel, body, subject, template: template_id ? { id: template_id, params: template_params } : undefined }));
      const status = queued ? await ctx.service((tx) => deliverMessage(tx, queued)) : "noted";
      return { conversationId, status, url: `${ctx.origin}/s/${a.scope.subAccountId}/conversations?c=${conversationId}` };
    },
  );

  tool("set_conversation_status", "Close or reopen a thread.", { ...subArg, conversation_id: z.uuid(), status: z.enum(["open", "closed"]) }, async ({ sub_account_id, conversation_id, status }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => setConversationStatus(tx, a.scope.subAccountId, conversation_id, status));
    return { ok: true };
  });

  tool(
    "assign_conversation",
    "Assign a thread to a team member of the account (ids from list_team, or agency staff), or unassign it with user_id null.",
    { ...subArg, conversation_id: z.uuid(), user_id: z.uuid().nullable() },
    async ({ sub_account_id, conversation_id, user_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => assignConversation(tx, a.scope.subAccountId, conversation_id, user_id));
      return { ok: true };
    },
  );

  tool("list_broadcasts", "Email and WhatsApp broadcasts with their delivery counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listBroadcasts(tx, a.scope.subAccountId));
  }, { readOnly: true });

  // ── Automations ──
  tool("list_workflows", "Automations (workflows) with their trigger, status and how many contacts are in them.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listWorkflows(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool("get_workflow", "A workflow's trigger, steps and recent activity. Step types: wait, wait_event, send_email, send_whatsapp, add_tag, if_else, webhook, meta_event (Send Meta event: datasetId, event, actionSource, value, currency, customData, eventIdFrom, identity), and more (see step_types).", { ...subArg, workflow_id: z.uuid() }, async ({ sub_account_id, workflow_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      const wf = await getWorkflow(tx, a.scope.subAccountId, workflow_id);
      if (!wf) throw new UserFacingError("No workflow with that id.");
      const progress = await workflowProgress(tx, workflow_id);
      return { ...wf, progress, step_types: STEP_TYPES, url: `${ctx.origin}/s/${a.scope.subAccountId}/automations/${workflow_id}` };
    });
  }, { readOnly: true });

  tool("set_workflow_status", "Turn a workflow on (active) or pause it.", { ...subArg, workflow_id: z.uuid(), status: z.enum(["active", "paused"]) }, async ({ sub_account_id, workflow_id, status }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => setWorkflowStatus(tx, a.scope.subAccountId, workflow_id, status));
    return { ok: true };
  });

  // ── Meta datasets ──
  tool(
    "list_meta_datasets",
    "Meta datasets (pixels) for the Conversions API: name, pixel id, whether a token is saved (never the token), test mode, on/off, and the latest events sent by automations (status and which customer information matched; no customer data).",
    { ...subArg, recent_events: z.number().int().min(0).max(50).default(10) },
    async ({ sub_account_id, recent_events }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const datasets = await listMetaDatasets(tx, a.scope.subAccountId);
        const events = recent_events ? await listMetaEventLog(tx, a.scope.subAccountId, { limit: recent_events }).catch(() => []) : [];
        return {
          datasets: datasets.map((d) => ({ id: d.id, name: d.name, pixel_id: d.pixelId, has_token: d.hasToken, test_mode: Boolean(d.testEventCode), enabled: d.enabled, last_test_at: d.lastTestAt ? iso(d.lastTestAt) : null, last_test_status: d.lastTestStatus })),
          recent_events: events.map((e) => ({ at: iso(e.createdAt), dataset_id: e.datasetId, event_name: e.eventName, status: e.status, test: e.test, source: e.source, match_keys: e.matchKeys, error: e.error, workflow_id: e.workflowId, contact_id: e.contactId })),
          url: `${ctx.origin}/s/${a.scope.subAccountId}/pages/tracking`,
        };
      });
    },
    { readOnly: true },
  );

  // ── Forms ──
  tool("list_forms", "Lead forms with submission counts (also usable on pages as a form section).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return (await ctx.as((tx) => listForms(tx, a.scope.subAccountId))).map((f) => ({ id: f.id, name: f.name, status: f.status, submissions: f.submissions, url: `${ctx.origin}/f/${f.id}` }));
  }, { readOnly: true });

  tool("list_form_submissions", "A form's latest submissions with the answers.", { ...subArg, form_id: z.uuid(), limit: z.number().int().min(1).max(500).default(50) }, async ({ sub_account_id, form_id, limit }) => {
    const a = await ctx.account(sub_account_id);
    const rows = await ctx.as((tx) => listSubmissions(tx, a.scope.subAccountId, form_id, limit));
    return (rows as { createdAt?: Date }[]).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
  }, { readOnly: true });
}
