import "server-only";
import {
  clientOrigins,
  dateRangeQuery,
  deleteConversationMessage,
  FORM_PURPOSES,
  deleteConversations,
  listMessageBlockedContacts,
  setContactMessagesBlocked,
  addFormToFunnel,
  idleAutomationText,
  idleFormAutomations,
  getConversationAi,
  saveConversationAi,
  setConversationAi,
  cancelScheduledMessage,
  markConversationRead,
  markConversationUnread,
  setConversationStarred,
  APPOINTMENT_STATUSES,
  appointmentStatus,
  deleteAppointment,
  pushAppointment,
  appointmentMeetingUrl,
  reassignAppointment,
  rescheduleAppointment,
  createSnippet,
  deleteSnippet,
  fillSnippet,
  listSnippets,
  updateSnippet,
  assignConversation,
  createFormFromSpec,
  FIELD_KINDS,
  ratingScale,
  formInputNames,
  getForm,
  headlessFormSnippet,
  updateFormFromSpec,
  type FormRecord,
  type FormSpecField,
  type FormSpecSettings,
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
  metaMatchHints,
  listSubmissions,
  listWorkflows,
  createWorkflowFolder,
  deleteWorkflowFolder,
  listWorkflowFolders,
  moveWorkflowFolder,
  moveWorkflowsIntoFolder,
  renameWorkflowFolder,
  workflowFolderByPath,
  workflowFolderLabel,
  listWorkflowVersions,
  regenerateInboundKey,
  restoreWorkflowVersion,
  testWorkflow,
  formStats,
  formConversion,
  openConversation,
  queueMessage,
  listWhatsAppQrNumbers,
  setAppointmentStatus,
  setCalendarBookingQuestions,
  setCalendarDateHours,
  setCalendarSeats,
  setConversationStatus,
  setWorkflowStatus,
  STEP_TYPES,
  UserFacingError,
  workflowProgress,
  LEAD_CHECK_MODEL_IDS,
  MAX_AI_INSTRUCTIONS,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { formSteps } from "@asr/core/form-steps";
import { bookingLengths, bookingPageSlots, withLength, ymdInZone, type Busy } from "@asr/core/availability";
import { z } from "zod";
import { argDates, rangeArgs } from "./date-args";
import { bookingContext, finishFreeBooking, placeBooking } from "@/lib/booking";
import { sendBookingMessagesNow } from "@/lib/booking-messages";
import { loadBookingCalendar } from "@/lib/page-forms";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/** Calendars and bookings, conversations, automations, forms and broadcasts. */
export function engageTools(tool: ToolFn, ctx: McpCtx) {
  /** Pushes an appointment's change to the connected Google / Outlook calendar (trusted step, as the app's actions do). Never fails the tool. */
  const syncAppointment = async (appointmentId: string, moved = false): Promise<string> => {
    try {
      return await ctx.service((tx) => pushAppointment(tx, appointmentId, fetch, moved ? { moved: true } : {}));
    } catch {
      return "failed";
    }
  };

  // ── Calendars ──
  tool("list_calendars", "Booking calendars (also usable on pages as a booking section).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const { links } = await ctx.audience(a.scope.subAccountId);
    return (await ctx.as((tx) => listCalendars(tx, a.scope.subAccountId))).map((c) => ({ id: c.id, name: c.name, durationMinutes: c.durationMinutes, status: c.status, bookingQuestions: c.bookingQuestions, seatsPerSlot: c.seatsPerSlot, bookingUrl: `${links}/book/${c.id}` }));
  }, { readOnly: true });

  tool(
    "set_calendar_booking_questions",
    "Replace a calendar's extra booking-form questions (asked after name, email and phone; up to 10). kind: text (short answer), long, or choice (give options). Keep a question's id when changing it; new ones need a new id (up to 12 lowercase letters or digits).",
    {
      ...subArg,
      calendar_id: z.uuid(),
      questions: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["text", "long", "choice"]), required: z.boolean().default(false), options: z.array(z.string()).default([]) })).max(10),
    },
    async ({ sub_account_id, calendar_id, questions }) => {
      const a = await ctx.account(sub_account_id);
      return { bookingQuestions: await ctx.as((tx) => setCalendarBookingQuestions(tx, a.scope.subAccountId, calendar_id, questions)) };
    },
  );

  tool(
    "set_calendar_seats",
    "Group bookings: how many people can book the same time on a one-person calendar (1 = one booking per time, up to 500), e.g. 10 for a class. The booking page shows the seats left. Group calendars can't make a meeting link per booking: put one shared link in the calendar's location.",
    {
      ...subArg,
      calendar_id: z.uuid(),
      seats: z.number().int().min(1).max(500),
    },
    async ({ sub_account_id, calendar_id, seats }) => {
      const a = await ctx.account(sub_account_id);
      return { seatsPerSlot: await ctx.as((tx) => setCalendarSeats(tx, a.scope.subAccountId, calendar_id, seats)) };
    },
  );
  tool(
    "set_calendar_date_hours",
    "Different opening hours on one date (they replace that weekday's usual hours for that date only). Give hours [] to close the whole day, or hours null to go back to the usual weekly hours. Times are HH:MM in the calendar's time zone.",
    {
      ...subArg,
      calendar_id: z.uuid(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
      hours: z.array(z.object({ start: z.string(), end: z.string() })).max(4).nullable(),
    },
    async ({ sub_account_id, calendar_id, date, hours }) => {
      const a = await ctx.account(sub_account_id);
      const dateHours = await ctx.as((tx) => setCalendarDateHours(tx, a.scope.subAccountId, calendar_id, date, hours));
      return { dateHours };
    },
  );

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

  const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
  tool(
    "get_free_slots",
    "Open times on a calendar: exactly the times its public booking page offers (its hours, date-specific hours, notice period, buffers, booking window, bookings, group seats, team members, busy times in connected Google / Outlook calendars and blocked time). Give a date, or from / to (at most 31 days; default the next 7 days). Times are grouped by date in `timezone` (default: the calendar's). Pass a slot's startsAt to book_appointment. Round robin calendars where visitors pick who they meet also return `team` (id, name): pass `team_member_id` for one person's times.",
    { ...subArg, calendar_id: z.uuid(), date: ymd.optional().describe("One day, YYYY-MM-DD (in timezone)"), from: ymd.optional().describe("First day, YYYY-MM-DD"), to: ymd.optional().describe("Last day, YYYY-MM-DD (included)"), timezone: z.string().max(64).optional().describe("IANA time zone, e.g. Asia/Kolkata (default: the calendar's)"),
      duration_minutes: z.number().int().min(5).max(480).optional().describe("Lengths to choose from: the times for one of the calendar's lengths (lengths in the result; default its own length)"),
      team_member_id: z.uuid().optional().describe("Visitors pick who they meet: one team member's times (an id from `team` in the result; default anyone available)") },
    async ({ sub_account_id, calendar_id, date, from, to, timezone, duration_minutes, team_member_id }) => {
      const a = await ctx.account(sub_account_id);
      const cal = await ctx.as((tx) => getCalendar(tx, a.scope.subAccountId, calendar_id));
      if (!cal) throw new UserFacingError("No calendar with that id in this client account.");
      const tz = timezone ?? cal.timezone;
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
      } catch {
        throw new UserFacingError(`Unknown time zone "${tz}". Use an IANA name such as Asia/Kolkata.`);
      }
      const today = ymdInZone(new Date(), tz);
      const first = date ?? from ?? today;
      const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      const last = date ?? to ?? addDays(first, 6);
      if (last < first) throw new UserFacingError("to must be on or after from.");
      if (Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`) > 30 * 86_400_000) throw new UserFacingError("Ask for at most 31 days at a time.");
      const bookingUrl = `${(await ctx.audience(a.scope.subAccountId)).links}/book/${calendar_id}`;
      // The same data and slot rules as the public booking page (signed out: only what a visitor sees).
      const data = cal.status === "active" ? await loadBookingCalendar(calendar_id) : null;
      if (!data || data.subAccountId !== a.scope.subAccountId || data.status !== "active")
        return { calendarId: calendar_id, timezone: tz, from: first, to: last, bookingUrl, days: [], note: "This calendar isn't taking bookings (it isn't active), so it has no open times." };
      const lengths = bookingLengths(data);
      const length = duration_minutes ?? data.durationMinutes;
      if (!lengths.includes(length)) throw new UserFacingError(`This calendar offers ${lengths.join(", ")} minutes. Pass one of those as duration_minutes.`);
      const toBusy = (list: [string, string][]): Busy[] => list.map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
      const pickable = data.team.flatMap((m) => (m.name ? [{ id: m.id, name: m.name }] : []));
      if (team_member_id && !pickable.some((m) => m.id === team_member_id))
        throw new UserFacingError(pickable.length ? "That team member isn't on this calendar. Use an id from `team`." : "This calendar doesn't let visitors pick who they meet.");
      const team = data.team.filter((m) => !team_member_id || m.id === team_member_id).map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: toBusy(m.busy) }));
      const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const label = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      const seats = (data.seatsPerSlot ?? 1) > 1;
      const days = new Map<string, { startsAt: string; time: string; label: string; seatsLeft?: number }[]>();
      for (const t of bookingPageSlots(withLength(data, length), toBusy(data.busy), team)) {
        const day = ymdInZone(t, tz);
        if (day < first || day > last) continue;
        const list = days.get(day) ?? [];
        const left = seats ? Math.max(0, data.seatsPerSlot - (data.taken?.[t.toISOString()] ?? 0)) : undefined;
        list.push({ startsAt: t.toISOString(), time: time.format(t), label: label.format(t), ...(left === undefined ? {} : { seatsLeft: left }) });
        days.set(day, list);
      }
      return {
        calendarId: calendar_id,
        timezone: tz,
        calendarTimezone: data.timezone,
        durationMinutes: length,
        ...(lengths.length > 1 ? { lengths } : {}),
        ...(pickable.length ? { team: pickable, ...(team_member_id ? { teamMemberId: team_member_id } : {}) } : {}),
        from: first,
        to: last,
        paid: data.price !== null,
        bookingUrl,
        days: [...days.entries()].map(([d, slots]) => ({ date: d, slots })),
      };
    },
    { readOnly: true },
  );

  tool(
    "book_appointment",
    "Book a slot on an active calendar for someone, through the same path as the public booking page: the slot must be free (get_free_slots lists them), the Google Meet or Zoom link is made, the booking goes into the connected Google / Outlook calendar, and the person gets the usual confirmation and reminders with their reschedule / cancel link. Returns appointmentId, manageUrl, meetingUrl and calendar_sync.",
    { ...subArg, calendar_id: z.uuid(), starts_at: z.iso.datetime({ offset: true }), name: z.string().min(1).max(120), email: z.email(), phone: z.string().max(40).default(""), notes: z.string().max(2000).default(""),
      answers: z.record(z.string(), z.string().max(2000)).default({}).describe("Answers to the calendar's booking questions, by question id (see list_calendars)"),
      duration_minutes: z.number().int().min(5).max(480).optional().describe("Lengths to choose from: how long, one of the calendar's lengths (get_free_slots with the same duration_minutes lists its times; default the calendar's length)"),
      team_member_id: z.uuid().optional().describe("Visitors pick who they meet: the team member to book with (from get_free_slots' `team`; default anyone available)"),
    },
    async ({ sub_account_id, calendar_id, starts_at, name, email, phone, notes, answers, duration_minutes, team_member_id }) => {
      // The person must be able to see the calendar; then it books through the public booking path.
      const a = await ctx.account(sub_account_id);
      const cal = await ctx.as((tx) => getCalendar(tx, a.scope.subAccountId, calendar_id));
      if (!cal) throw new UserFacingError("No calendar with that id in this client account.");
      // Paid calendars confirm a booking only once the visitor pays on the booking page.
      if (cal.productId) throw new UserFacingError("This calendar takes payment for bookings. Send the person the booking page link instead.");
      const context = await bookingContext(calendar_id, starts_at);
      if (context.price) throw new UserFacingError("This calendar takes payment for bookings. Send the person the booking page link instead.");
      const booked = await placeBooking(calendar_id, { startsAt: starts_at, name, email, phone, notes, answers, durationMinutes: duration_minutes, hostId: team_member_id }, context);
      const done = await finishFreeBooking(booked.appointmentId, (await ctx.audience(a.scope.subAccountId)).links ?? ctx.origin);
      // The confirmation email (with the manage link and Meet link) goes out now, as for a booking on the page.
      await sendBookingMessagesNow(booked.appointmentId);
      return { appointmentId: booked.appointmentId, startsAt: booked.start.toISOString(), durationMinutes: booked.durationMinutes, manageUrl: done.manageUrl, meetingUrl: done.meetingUrl, calendar_sync: done.calendarSync };
    },
  );

  tool(
    "set_appointment_status",
    "Mark an appointment completed, no-show, cancelled or booked. A cancellation can carry an optional reason (saved on the booking, shown in the app and as {{appointment.cancel_reason}} in automations); any other status clears it. list_appointments returns it as cancelReason.",
    { ...subArg, appointment_id: z.uuid(), status: z.enum(APPOINTMENT_STATUSES), reason: z.string().max(500).optional().describe("Why it was cancelled (status cancelled only)") },
    async ({ sub_account_id, appointment_id, status, reason }) => {
      const a = await ctx.account(sub_account_id);
      const found = await ctx.as((tx) => setAppointmentStatus(tx, a.scope.subAccountId, appointment_id, status, reason));
      if (!found) throw new UserFacingError("No appointment with that id in this client account.");
      // Keep the connected Google / Outlook calendar in step, as the app does (adds or removes the event).
      return { ok: true, calendar_sync: await syncAppointment(appointment_id) };
    },
  );

  tool(
    "delete_appointment",
    "Delete an appointment for good (to keep a record and tell automations, set_appointment_status cancelled instead). Its Google / Outlook event and Zoom meeting are removed first. No message goes to the person.",
    { ...subArg, appointment_id: z.uuid() },
    async ({ sub_account_id, appointment_id }) => {
      const a = await ctx.account(sub_account_id);
      // Only one the person can see (RLS), and its event goes before the row it's found by.
      if (!(await ctx.as((tx) => appointmentStatus(tx, a.scope.subAccountId, appointment_id)))) throw new UserFacingError("No appointment with that id in this client account.");
      let calendarSync: string;
      try {
        calendarSync = await ctx.service((tx) => pushAppointment(tx, appointment_id, fetch, { removing: true }));
      } catch {
        calendarSync = "failed";
      }
      const deleted = await ctx.as((tx) => deleteAppointment(tx, a.scope.subAccountId, appointment_id));
      if (!deleted) throw new UserFacingError("That appointment couldn't be deleted.");
      return { deleted: true, calendar_sync: calendarSync };
    },
  );

  tool(
    "reschedule_appointment",
    "Move a booked appointment to another time (same length). Like the team's Move in the app: not held to the booking hours or notice period, but a time that clashes with another booking on the calendar is refused. Reminders go out again for the new time, a note is added to the contact, and the connected Google / Outlook event (and Zoom meeting) moves too. Get the id from list_appointments.",
    { ...subArg, appointment_id: z.uuid(), starts_at: z.iso.datetime({ offset: true }).describe("New start, e.g. 2026-12-10T15:30:00+05:30") },
    async ({ sub_account_id, appointment_id, starts_at }) => {
      const a = await ctx.account(sub_account_id);
      const { moved } = await ctx.as((tx) => rescheduleAppointment(tx, { subAccountId: a.scope.subAccountId, userId: a.scope.userId }, appointment_id, new Date(starts_at)));
      return { moved, calendar_sync: moved ? await syncAppointment(appointment_id, true) : "unchanged" };
    },
  );

  tool(
    "change_appointment_host",
    "Change who a booked round robin appointment is with, at the same time (like Change who it's with in the app). `host_user_id` must be on the calendar's team (get_calendar lists it); a time that person already has booked on the calendar is refused. A note is added to the contact. The Google / Outlook event and the Zoom meeting move to the new person when they were in the previous person's own calendar or Zoom, which gives the visitor a new meeting link (`link_changed`: send it to them).",
    { ...subArg, appointment_id: z.uuid(), host_user_id: z.uuid() },
    async ({ sub_account_id, appointment_id, host_user_id }) => {
      const a = await ctx.account(sub_account_id);
      const { changed, meetingUrl } = await ctx.as((tx) => reassignAppointment(tx, { subAccountId: a.scope.subAccountId, userId: a.scope.userId }, appointment_id, host_user_id));
      if (!changed) return { changed, calendar_sync: "unchanged", link_changed: false };
      let calendarSync: string;
      try {
        calendarSync = await ctx.service((tx) => pushAppointment(tx, appointment_id, fetch, { rehost: true }));
      } catch {
        calendarSync = "failed";
      }
      const now = await ctx.as((tx) => appointmentMeetingUrl(tx, a.scope.subAccountId, appointment_id));
      return { changed, calendar_sync: calendarSync, link_changed: !!meetingUrl && now !== meetingUrl, meeting_url: now };
    },
  );

  // ── Conversations ──
  tool(
    "list_conversations",
    "Inbox threads (email, WhatsApp, notes), newest first, with who each is assigned to and whether it's starred. Filter by open, closed, unread, starred, mine (open and assigned to the signed-in user) or unassigned, or search.",
    { ...subArg, status: z.enum(["open", "closed", "unread", "starred", "mine", "unassigned"]).optional(), query: z.string().max(200).optional() },
    async ({ sub_account_id, status, query }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listConversations(tx, a.scope.subAccountId, { status, q: query, userId: a.scope.userId }));
    },
    { readOnly: true },
  );

  tool(
    "update_conversation",
    "Star or unstar a thread (shared with the team), mark it unread so it shows bold with a count until someone opens it, or mark it read (its count goes to 0, as opening it does).",
    { ...subArg, conversation_id: z.uuid(), starred: z.boolean().optional(), mark_unread: z.boolean().optional(), mark_read: z.boolean().optional() },
    async ({ sub_account_id, conversation_id, starred, mark_unread, mark_read }) => {
      const a = await ctx.account(sub_account_id);
      if (starred === undefined && !mark_unread && !mark_read) throw new UserFacingError("Pass starred, mark_unread or mark_read.");
      if (mark_unread && mark_read) throw new UserFacingError("Pass mark_unread or mark_read, not both.");
      await ctx.as(async (tx) => {
        if (starred !== undefined) await setConversationStarred(tx, a.scope.subAccountId, conversation_id, starred);
        if (mark_unread) await markConversationUnread(tx, a.scope.subAccountId, conversation_id);
        if (mark_read) await markConversationRead(tx, a.scope.subAccountId, conversation_id);
      });
      return { ok: true };
    },
  );

  tool(
    "set_contact_messages_blocked",
    "Block (or unblock with blocked: false) messages from a contact. While blocked, their new WhatsApp, email, website chat, Facebook and Instagram messages (DMs, story replies, comments) are dropped: not kept, not shown, no unread count, notification, automation or AI reply. Nothing is sent to them and nothing changes at Meta; you can still message them. Needs \"Send messages\". Only when the user asks.",
    { ...subArg, contact_id: z.uuid(), blocked: z.boolean() },
    async ({ sub_account_id, contact_id, blocked }) => {
      await ctx.account(sub_account_id);
      const changed = await ctx.as((tx) => setContactMessagesBlocked(tx, contact_id, blocked));
      return { contact_id, blocked, changed };
    },
  );

  tool(
    "list_blocked_contacts",
    "Contacts whose messages are blocked in the account (newest first): contact_id, name, email, phone, when and by whom.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listMessageBlockedContacts(tx, a.scope.subAccountId));
    },
    { readOnly: true },
  );

  tool(
    "delete_message",
    "Delete one message or internal note from a conversation, in the app only: it is NOT deleted from the original email, WhatsApp, Facebook or Instagram. Logged in the activity log. Needs \"Send messages\". Only when the user clearly asks.",
    { ...subArg, message_id: z.uuid() },
    async ({ sub_account_id, message_id }) => {
      await ctx.account(sub_account_id);
      const deleted = await ctx.as((tx) => deleteConversationMessage(tx, message_id));
      if (!deleted) throw new UserFacingError("No message with that id.");
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "delete_conversations",
    "Delete conversations (up to 200) with all their messages, in the app only: nothing is deleted from email, WhatsApp, Facebook or Instagram. The contacts and their other history stay; a new message from them starts a new conversation. Logged in the activity log. Needs \"Send messages\". Only when the user clearly asks.",
    { ...subArg, conversation_ids: z.array(z.uuid()).min(1).max(200) },
    async ({ sub_account_id, conversation_ids }) => {
      const a = await ctx.account(sub_account_id);
      const deleted = await ctx.as((tx) => deleteConversations(tx, a.scope.subAccountId, conversation_ids));
      return { deleted };
    },
    { destructive: true },
  );

  tool("cancel_scheduled_message", "Cancel a message scheduled to send later (yours, or anyone's if you're an admin). Get its id from get_conversation (status \"scheduled\").", { ...subArg, message_id: z.uuid() }, async ({ sub_account_id, message_id }) => {
    await ctx.account(sub_account_id);
    await ctx.as((tx) => cancelScheduledMessage(tx, message_id));
    return { ok: true };
  });

  tool("get_conversation", "A thread's messages with channel, direction and delivery status.", { ...subArg, conversation_id: z.uuid() }, async ({ sub_account_id, conversation_id }) => {
    const a = await ctx.account(sub_account_id);
    const c = await ctx.as((tx) => getConversation(tx, a.scope.subAccountId, conversation_id));
    if (!c) throw new UserFacingError("No conversation with that id.");
    return c;
  }, { readOnly: true });

  tool(
    "list_whatsapp_numbers",
    "The account's linked WhatsApp (QR) numbers: id, owner (team member), phone, status (connected / connecting / qr / disconnected), which is the default and whether unknown senders become contacts (create_contacts; set_whatsapp_number_create_contacts). Use an id as send_message's whatsapp_number_id a send_whatsapp step's qrFrom or a notify_team step's whatsappNumber.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const rows = await ctx.as((tx) => listWhatsAppQrNumbers(tx, a.scope.subAccountId));
      return rows.map((n) => ({ id: n.id, owner_user_id: n.ownerUserId, owner: n.ownerName, phone: n.phone, status: n.status, is_default: n.isDefault, create_contacts: n.createContacts, problem: n.lastError }));
    },
    { readOnly: true },
  );

  tool(
    "send_message",
    "Send a message to a contact: email, WhatsApp (official API; free text only within 24 hours of their last message), WhatsApp QR (linked phone), website chat (answers the visitor in the chat widget straight away; for threads that started there), or an internal note. Opens the thread if needed. Only send when the user asks.",
    {
      ...subArg,
      contact_id: z.uuid(),
      channel: z.enum(["email", "whatsapp", "whatsapp_qr", "chat", "note"]),
      body: z.string().max(10_000).default(""),
      subject: z.string().max(200).optional().describe("Email only"),
      cc: z.string().max(2_000).optional().describe("Email only: copies, addresses separated by commas (up to 10 Cc and Bcc in all; not with send_at)"),
      bcc: z.string().max(2_000).optional().describe("Email only: hidden copies, addresses separated by commas"),
      template_id: z.uuid().optional().describe("WhatsApp API: an approved template id (works outside the 24-hour window)"),
      template_params: z.array(z.string().max(500)).max(20).default([]),
      whatsapp_number_id: z
        .uuid()
        .optional()
        .describe("WhatsApp QR only: send from this number (list_whatsapp_numbers). Left out: the conversation's number, the contact owner's, yours, then the default."),
      send_at: z
        .string()
        .max(40)
        .optional()
        .describe("Send later: an ISO time with offset (e.g. 2026-12-05T10:00:00+05:30), or YYYY-MM-DDTHH:mm in the account's time zone. Up to 90 days ahead; not for notes or files."),
    },
    async ({ sub_account_id, contact_id, channel, body, subject, cc, bcc, template_id, template_params, whatsapp_number_id, send_at }) => {
      const a = await ctx.account(sub_account_id);
      const conversationId = await ctx.as((tx) => openConversation(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, contact_id));
      const queued = await ctx.as((tx) =>
        queueMessage(tx, a.scope, conversationId, { channel, body, subject, cc, bcc, template: template_id ? { id: template_id, params: template_params } : undefined, sendAt: send_at, timezone: a.subAccount.timezone || "Asia/Kolkata", qrChannelId: channel === "whatsapp_qr" ? whatsapp_number_id : undefined }),
      );
      const status = channel === "chat" ? "sent" : send_at && channel !== "note" ? "scheduled" : queued ? await ctx.service((tx) => deliverMessage(tx, queued)) : "noted";
      return { conversationId, status, url: `${ctx.origin}/s/${a.scope.subAccountId}/conversations?c=${conversationId}` };
    },
  );

  tool(
    "get_conversation_ai",
    "AI replies settings: whether the AI answers website chat / WhatsApp (API) / WhatsApp (QR) messages for this client account, its name, instructions, business details, hand-off message and reply limit. It uses the account's AI connection (Settings → AI: its own key, or its agency's).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const settings = await ctx.as((tx) => getConversationAi(tx, a.scope.subAccountId));
      return { ...settings, url: `${ctx.origin}/s/${a.scope.subAccountId}/conversations/channels?tab=chat` };
    },
    { readOnly: true },
  );

  tool(
    "update_conversation_ai",
    "Change AI replies (admins). Fields left out keep their value. Turning it on needs instructions or business details. The AI uses only the business details for facts, hands the conversation to the team (with a note) when it can't help or after max_replies, and stops in a conversation once a team member replies there.",
    {
      ...subArg,
      enabled: z.boolean().optional(),
      channels: z.array(z.enum(["chat", "whatsapp", "whatsapp_qr"])).max(3).optional(),
      name: z.string().max(60).optional().describe("What the assistant calls itself, e.g. \"Asha from Smile Dental\""),
      instructions: z.string().max(4000).optional().describe("Its job and tone, e.g. what to help with and what to aim for (book a call, a link)"),
      knowledge: z.string().max(20000).optional().describe("Business details: services, prices, hours, address, links, FAQs"),
      handoff_message: z.string().max(500).optional(),
      max_replies: z.number().int().min(1).max(50).optional(),
    },
    async ({ sub_account_id, enabled, channels, name, instructions, knowledge, handoff_message, max_replies }) => {
      const a = await ctx.account(sub_account_id);
      const current = await ctx.as((tx) => getConversationAi(tx, a.scope.subAccountId));
      const next = {
        ...current,
        ...(enabled !== undefined ? { enabled } : {}),
        ...(channels ? { channels } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(instructions !== undefined ? { instructions } : {}),
        ...(knowledge !== undefined ? { knowledge } : {}),
        ...(handoff_message !== undefined ? { handoffMessage: handoff_message } : {}),
        ...(max_replies !== undefined ? { maxReplies: max_replies } : {}),
      };
      await ctx.as((tx) => saveConversationAi(tx, a.scope, next));
      return { ...(await ctx.as((tx) => getConversationAi(tx, a.scope.subAccountId))), url: `${ctx.origin}/s/${a.scope.subAccountId}/conversations/channels?tab=chat` };
    },
  );

  tool(
    "set_conversation_ai",
    "Stop the AI in one conversation (on: false), or let it reply there again (on: true; its reply count starts over).",
    { ...subArg, conversation_id: z.uuid(), on: z.boolean() },
    async ({ sub_account_id, conversation_id, on }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => setConversationAi(tx, a.scope.subAccountId, conversation_id, on));
      return { ok: true };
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

  // ── Snippets (saved replies) ──
  tool("list_snippets", "Saved replies the team inserts into conversations (with merge fields like {{contact.first_name}}).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listSnippets(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool(
    "fill_snippet",
    "A snippet with its merge fields filled for a contact (and you as {{user.*}}), ready to send with send_message.",
    { ...subArg, snippet_id: z.uuid(), contact_id: z.uuid().optional() },
    async ({ sub_account_id, snippet_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => fillSnippet(tx, a.scope.subAccountId, snippet_id, { contactId: contact_id ?? null, userId: ctx.userId }));
    },
    { readOnly: true },
  );

  const snippetArgs = {
    name: z.string().min(1).max(80),
    body: z.string().min(1).max(5000).describe("The reply; merge fields work: {{contact.first_name | there}}, {{user.first_name}}, {{location.name}}, {{custom_values.<key>}}"),
    subject: z.string().max(200).optional().describe("Email subject used when the email has none yet"),
  };
  tool("create_snippet", "Save a reply the team can insert into conversations.", { ...subArg, ...snippetArgs }, async ({ sub_account_id, name, body, subject }) => {
    const a = await ctx.account(sub_account_id);
    return { id: await ctx.as((tx) => createSnippet(tx, a.scope, { name, body, subject })) };
  });

  tool("update_snippet", "Change a snippet's name, reply or email subject.", { ...subArg, snippet_id: z.uuid(), ...snippetArgs }, async ({ sub_account_id, snippet_id, name, body, subject }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => updateSnippet(tx, a.scope.subAccountId, snippet_id, { name, body, subject }));
    return { ok: true };
  });

  tool("delete_snippet", "Delete a snippet.", { ...subArg, snippet_id: z.uuid() }, async ({ sub_account_id, snippet_id }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => deleteSnippet(tx, a.scope.subAccountId, snippet_id));
    return { ok: true };
  }, { destructive: true });

  tool("list_broadcasts", "Email and WhatsApp broadcasts with their delivery counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listBroadcasts(tx, a.scope.subAccountId));
  }, { readOnly: true });

  // ── Automations ──
  tool("list_workflows", "Automations (workflows) with their trigger, status, how many contacts are in them and their folder (folder_id, folder_path like \"Clients / Onboarding\"; null: not in a folder).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      const [list, folders] = await Promise.all([listWorkflows(tx, a.scope.subAccountId), listWorkflowFolders(tx, a.scope.subAccountId)]);
      return list.map(({ folderId, ...w }) => ({ ...w, folder_id: folderId, folder_path: folderId ? workflowFolderLabel(folders, folderId) : null }));
    });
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
  tool(
    "regenerate_workflow_webhook",
    "A new URL for an automation's \"Inbound webhook\" trigger (people who can edit automations). The old URL stops working at once, so update whatever posts to it. Returns the new URL; keep it private.",
    { ...subArg, workflow_id: z.uuid() },
    async ({ sub_account_id, workflow_id }) => {
      const a = await ctx.account(sub_account_id);
      const key = await ctx.as((tx) => regenerateInboundKey(tx, a.scope.subAccountId, workflow_id));
      return { webhook_url: `${ctx.origin}/api/hooks/workflows/${key}` };
    },
  );
  // ── Automation folders (docs/AUTOMATIONS-MCP.md "Folders"): they nest, like GHL's workflow folders ──
  const folderPath = z.string().max(250).describe('A folder path, names separated by "/", e.g. "Clients / Onboarding" (names case ignored; "" = the top, no folder)');
  tool(
    "list_workflow_folders",
    "The account's automation folders (they nest, 5 levels at most): id, name, parent_id, path (\"Clients / Onboarding\"), workflows directly in it and in it with its subfolders.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const folders = await ctx.as((tx) => listWorkflowFolders(tx, a.scope.subAccountId));
      return folders
        .map((f) => ({ id: f.id, name: f.name, parent_id: f.parentId, path: workflowFolderLabel(folders, f.id), workflows: f.count, workflows_with_subfolders: f.total }))
        .sort((x, y) => x.path.localeCompare(y.path, "en", { numeric: true, sensitivity: "base" }));
    },
    { readOnly: true },
  );
  tool(
    "create_workflow_folder",
    "Makes an automation folder: name inside parent_id (omit for the top), or a whole path (\"Clients / Onboarding / Week 1\"), making the folders that are missing. Returns its id and path. Admins only.",
    { ...subArg, name: z.string().max(40).optional().describe("Folder name (no /)"), parent_id: z.uuid().optional(), path: folderPath.optional() },
    async ({ sub_account_id, name, parent_id, path }) => {
      const a = await ctx.account(sub_account_id);
      if (!name === !path) throw new UserFacingError("Pass name (with parent_id for a subfolder) or path.");
      return ctx.as(async (tx) => {
        const id = path ? await workflowFolderByPath(tx, a.scope, path) : await createWorkflowFolder(tx, a.scope, name!, parent_id ?? null);
        if (!id) throw new UserFacingError("Name the folder.");
        return { id, path: workflowFolderLabel(await listWorkflowFolders(tx, a.scope.subAccountId), id) };
      });
    },
  );
  tool(
    "update_workflow_folder",
    "Renames an automation folder and/or moves it (with everything in it) inside another folder (parent_id; null = the top). A folder can't go inside itself. Admins only.",
    { ...subArg, folder_id: z.uuid(), name: z.string().max(40).optional(), parent_id: z.uuid().nullable().optional() },
    async ({ sub_account_id, folder_id, name, parent_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        if (name !== undefined) await renameWorkflowFolder(tx, a.scope.subAccountId, folder_id, name);
        if (parent_id !== undefined) await moveWorkflowFolder(tx, a.scope.subAccountId, folder_id, parent_id);
        return { ok: true, path: workflowFolderLabel(await listWorkflowFolders(tx, a.scope.subAccountId), folder_id) };
      });
    },
  );
  tool(
    "delete_workflow_folder",
    "Deletes an automation folder. No automation is deleted: its automations and subfolders move up into the folder it was in (or to the top). Admins only.",
    { ...subArg, folder_id: z.uuid() },
    async ({ sub_account_id, folder_id }) => {
      const a = await ctx.account(sub_account_id);
      const moved = await ctx.as((tx) => deleteWorkflowFolder(tx, a.scope.subAccountId, folder_id));
      return { ok: true, workflows_moved_up: moved };
    },
    { destructive: true },
  );
  tool(
    "move_workflows_to_folder",
    "Puts automations in a folder: folder_id (from list_workflow_folders; null = out of any folder), or folder, a name or path like \"Clients / Onboarding\" (missing folders are made; \"\" = out of any folder). Admins only.",
    { ...subArg, workflow_ids: z.array(z.uuid()).min(1).max(200), folder_id: z.uuid().nullable().optional(), folder: folderPath.optional() },
    async ({ sub_account_id, workflow_ids, folder_id, folder }) => {
      const a = await ctx.account(sub_account_id);
      if (folder_id === undefined && folder === undefined) throw new UserFacingError("Pass folder_id or folder.");
      return ctx.as(async (tx) => {
        const target = folder_id !== undefined ? folder_id : await workflowFolderByPath(tx, a.scope, folder!);
        const moved = await moveWorkflowsIntoFolder(tx, a.scope.subAccountId, workflow_ids, target);
        return { ok: true, moved, folder_id: target, folder_path: target ? workflowFolderLabel(await listWorkflowFolders(tx, a.scope.subAccountId), target) : null };
      });
    },
  );

  tool(
    "list_workflow_versions",
    "An automation's version history: the versions earlier saves replaced (newest first, up to 50), each with its name, when it was saved and replaced, who replaced it, its trigger and a line per step. Restore one with restore_workflow_version.",
    { ...subArg, workflow_id: z.uuid(), limit: z.number().int().min(1).max(50).default(20) },
    async ({ sub_account_id, workflow_id, limit }) => {
      const a = await ctx.account(sub_account_id);
      const list = await ctx.as((tx) => listWorkflowVersions(tx, a.scope.subAccountId, workflow_id, limit));
      return {
        versions: list.map((v) => ({ id: v.id, name: v.name, saved_at: iso(v.savedAt), replaced_at: iso(v.replacedAt), replaced_by: v.replacedBy, trigger: v.trigger, step_count: v.stepCount, steps: v.steps })),
        url: `${ctx.origin}/s/${a.scope.subAccountId}/automations/${workflow_id}`,
      };
    },
    { readOnly: true },
  );
  tool(
    "restore_workflow_version",
    "Put an earlier version of an automation back (from list_workflow_versions). It's a save: the current version is kept in the history, so this can be undone. Contacts already in it carry on from the same step number. Admins only.",
    { ...subArg, workflow_id: z.uuid(), version_id: z.uuid() },
    async ({ sub_account_id, workflow_id, version_id }) => {
      const a = await ctx.account(sub_account_id);
      const { name, warning } = await ctx.as((tx) => restoreWorkflowVersion(tx, a.scope.subAccountId, workflow_id, version_id));
      return { ok: true, name, warning, url: `${ctx.origin}/s/${a.scope.subAccountId}/automations/${workflow_id}` };
    },
  );
  tool(
    "test_workflow",
    "Test an automation on one contact: runs it as saved within a minute, even while it's a draft or paused, skipping waits (Wait, Drip, Wait for event / until / time window). The steps really happen (messages are sent, the contact is changed), so test on a team member's own contact. Fails if the contact is already going through it. Its steps show in the automation's recent activity (get_workflow).",
    { ...subArg, workflow_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, workflow_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as(async (tx) => {
        if (!(await getWorkflow(tx, a.scope.subAccountId, workflow_id))) throw new UserFacingError("Workflow not found.");
      });
      const run_id = await ctx.as((tx) => testWorkflow(tx, workflow_id, contact_id));
      return { ok: true, run_id, url: `${ctx.origin}/s/${a.scope.subAccountId}/automations/${workflow_id}` };
    },
  );

  // ── Meta datasets ──
  tool(
    "list_meta_datasets",
    "Meta datasets (pixels) for the Conversions API: name, pixel id, whether a token is saved (never the token), test mode, on/off, and the latest events sent (status, which customer information matched and event match quality hints: what's missing and how to add it; no customer data).",
    { ...subArg, recent_events: z.number().int().min(0).max(50).default(10) },
    async ({ sub_account_id, recent_events }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const datasets = await listMetaDatasets(tx, a.scope.subAccountId);
        const events = recent_events ? await listMetaEventLog(tx, a.scope.subAccountId, { limit: recent_events }).catch(() => []) : [];
        return {
          datasets: datasets.map((d) => ({ id: d.id, name: d.name, pixel_id: d.pixelId, has_token: d.hasToken, test_mode: Boolean(d.testEventCode), enabled: d.enabled, last_test_at: d.lastTestAt ? iso(d.lastTestAt) : null, last_test_status: d.lastTestStatus })),
          recent_events: events.map((e) => ({ at: iso(e.createdAt), dataset_id: e.datasetId, event_name: e.eventName, status: e.status, test: e.test, source: e.source, match_keys: e.matchKeys, match_hints: e.status === "sent" ? metaMatchHints(e.matchKeys) : [], error: e.error, error_code: e.errorCode, meta_messages: e.messages, workflow_id: e.workflowId, contact_id: e.contactId })),
          url: `${ctx.origin}/s/${a.scope.subAccountId}/pages/tracking`,
        };
      });
    },
    { readOnly: true },
  );

  // ── Forms ──
  tool("list_forms", "Lead forms with submission counts (also usable on pages as a form section).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const { links } = await ctx.audience(a.scope.subAccountId);
    return (await ctx.as((tx) => listForms(tx, a.scope.subAccountId))).map((f) => ({ id: f.id, name: f.name, status: f.status, submissions: f.submissions, url: `${links}/f/${f.id}` }));
  }, { readOnly: true });

  const formFieldArg = z.object({
    id: z.string().max(40).optional().describe("Keep a field when updating: its id from get_form. New fields get one automatically."),
    kind: z.enum(FIELD_KINDS).describe(
      "Contact fields: first_name, last_name, email, phone, company. custom: fills a contact custom field (custom_field_key). Questions: text, textarea, select, radio, checkboxes (need options), date, number, rating (1-5 stars, or 0-10 with scale nps; answers are the numbers as text), consent, signature. hidden: filled from a link parameter (param). heading: a note. page_break: starts a new step (multi-step form).",
    ),
    label: z.string().max(300).optional().describe("Question text (defaults: the kind's name, or the custom field's name)"),
    required: z.boolean().optional(),
    placeholder: z.string().max(200).optional(),
    options: z.array(z.string().min(1).max(200)).max(50).optional().describe("Choices for select, radio and checkboxes"),
    scale: z.enum(["stars", "nps"]).optional().describe("kind rating: stars (1 to 5, default) or nps (0 to 10)"),
    custom_field_key: z.string().max(80).optional().describe("kind custom: the contact custom field's key (list_custom_fields / create_custom_field)"),
    param: z.string().max(60).optional().describe("kind hidden: the link parameter, e.g. coupon"),
    show_if: z.object({ field_id: z.string().max(40), equals: z.string().max(200) }).optional().describe("Show only when an earlier field (by id) has this answer"),
    jumps: z
      .array(z.object({ equals: z.string().max(200), to: z.string().min(1).max(40) }))
      .max(50)
      .optional()
      .describe('select / radio / rating in a multi-step form: when the answer equals `equals`, skip ahead to the later page_break whose id is `to` (give that page_break an id), or to "submit" to finish the form'),
  });
  const color = (what: string) => z.string().max(20).nullable().optional().describe(`${what}: #rrggbb (or #rrggbbaa, or transparent); null clears it`);
  const themeArg = z
    .object({
      preset: z.enum(["light", "dark"]).optional().describe("Starting colours: light (default) or dark. Forms never follow the app's dark mode."),
      match_page: z
        .boolean()
        .optional()
        .describe("Take the look of the page the form is on: on our funnel pages the page's theme; on any other site (forms.js pop-ups and embeds) its background, heading colour, font and main button. On by default for funnel template forms."),
      background: color("Behind the form (pop-up box, embed, hosted page)"),
      card: color("A card around the fields"),
      text: color("Labels and text"),
      input_bg: color("Input background"),
      input_border: color("Input border"),
      input_text: color("Input text"),
      button_bg: color("Button background (instead of primary_color)"),
      button_text: color("Button text"),
      button_border: color("Button border"),
      button_shadow: z.string().max(240).nullable().optional().describe('Button shadow: "none" or lengths and colours, e.g. "3px 4px 0 #8a5600"; null clears it'),
      font: z.string().max(40).nullable().optional().describe("A Google font name, e.g. Poppins or DM Sans (loaded automatically); null for the default"),
      radius: z.number().int().min(0).max(40).nullable().optional().describe("Corner radius in px for inputs and the button; null for the default"),
    })
    .optional()
    .describe("The form's look. To match a page you built, pass its colours and font, or match_page: true. Only the keys you pass change.");
  const popupHeaderArg = z
    .object({
      title: z.string().max(120).nullable().optional().describe("The program's title, e.g. \"Hair Growth Blueprint\""),
      image_url: z.string().max(1000).nullable().optional().describe("https link to the mega bundle or collage image (a transparent PNG works best); it shrinks so the pop-up fits the screen"),
      kicker: z.string().max(120).nullable().optional().describe('The line above the offer; "Take your next step" when left out, "" hides it'),
      price: z.string().max(40).nullable().optional().describe('e.g. "1999" (shown as ₹1,999) or "₹1,999"'),
      offer: z.string().max(160).nullable().optional().describe('Instead of "Get <title> for ₹<price>"'),
    })
    .optional()
    .describe("The header above the form when a button opens it in a pop-up: title, image, kicker line, offer line, then the form. A page's popup settings or the button's data-asr-popup-title / -image / -kicker / -price / -offer attributes override each field. null clears one.");
  const toPopupHeader = (h: z.infer<typeof popupHeaderArg>) =>
    h && Object.fromEntries(Object.entries({ title: h.title, image: h.image_url, kicker: h.kicker, price: h.price, offer: h.offer }).filter(([, v]) => v !== undefined));
  const toTheme = (t: z.infer<typeof themeArg>) =>
    t &&
    Object.fromEntries(
      Object.entries({
        preset: t.preset,
        matchPage: t.match_page,
        background: t.background,
        card: t.card,
        text: t.text,
        inputBg: t.input_bg,
        inputBorder: t.input_border,
        inputText: t.input_text,
        buttonBg: t.button_bg,
        buttonText: t.button_text,
        buttonBorder: t.button_border,
        buttonShadow: t.button_shadow,
        font: t.font,
        radius: t.radius,
      }).filter(([, v]) => v !== undefined),
    );
  const formSettingsArg = z
    .object({
      submit_label: z.string().min(1).max(60).optional(),
      success_message: z.string().max(1000).optional().describe("Shown after sending when there's no redirect"),
      redirect_url: z.string().max(500).optional().describe("Full https:// link of the thank-you page to go to after sending (empty string: none)"),
      tags: z.array(z.string().min(1).max(50)).max(20).optional().describe("Tags added to the contact (tags can start automations)"),
      meta_event: z.string().max(40).optional().describe("The Meta event a submission counts as: Lead, SubmitApplication, CompleteRegistration, Contact or any standard or custom name (default Lead). In a funnel only the person's first opt-in in 24 hours sends Lead."),
      purpose: z.enum(FORM_PURPOSES).optional().describe("What the form is for: optin (Lead), application (assessment or survey: SubmitApplication), registration (CompleteRegistration), contact (Contact) or other. Without meta_event it sets the Meta event to that default."),
      layout: z.enum(["steps", "one_per_screen"]).optional().describe("steps: one screen per page_break; one_per_screen: one question at a time"),
      save_answers: z.boolean().optional().describe("Ignored: every form now saves each answer in its own contact custom field. Use answers_group to pick where they show."),
      answers_group: z.enum(["form", "qualifying"]).optional().describe("Where the answers show on the contact's page: form (a field group named after the form, the default) or qualifying (Qualifying details)"),
      save_first_step: z.boolean().optional().describe("Multi-step: save the lead as soon as the first step is done"),
      validate_leads: z.boolean().optional().describe("Reject fake emails and junk phone numbers (default on)"),
      ai_check: z
        .object({
          enabled: z.boolean().optional(),
          instructions: z.string().max(MAX_AI_INSTRUCTIONS).optional().describe("AI qualification training: good and bad applicants for this form, in plain words (never shown to visitors)"),
          model: z.enum(["", ...LEAD_CHECK_MODEL_IDS]).optional().describe("The AI model, used while the connected key is from that provider. Empty: that provider's quick, cheap one"),
        })
        .optional()
        .describe('"AI answer check" (default off): after submit, AI reads the answers with the account\'s AI key and lets only real, qualified leads go on to the redirect (and book on a calendar there). Others see a polite reason per question and can fix their answers up to 3 times. It also learns from the team\'s corrections (list_form_ai_examples). No key or an AI problem lets the lead through. The agency must allow it for the account (get_ai_lead_check_accounts) (docs/FORMS.md)'),
      contact_link: z.boolean().optional().describe("Pass the person on to the next page of this account (a signed asr_c link) so it can show their first name and book them without asking again (docs/CUSTOM-PAGES.md). On for forms made from a custom page's HTML; default off"),
      phone_country: z.string().length(2).nullable().optional().describe("Country phone fields start on, two letters (e.g. IN for +91). null: the client account's country (from its time zone), else the visitor's"),
      primary_color: z.string().max(20).optional().describe("Button colour, e.g. #4f46e5"),
      theme: themeArg,
      popup_header: popupHeaderArg,
      scoring: z
        .object({
          enabled: z.boolean().optional().describe("Scoring on or off (turned on automatically when you pass points)"),
          points: z
            .record(z.string().max(40), z.record(z.string().max(200), z.number().int().min(-1000).max(1000)))
            .optional()
            .describe('Points per answer: { "<field id>": { "<answer>": points } } for select / radio / checkboxes / rating fields (give those fields an id). Replaces all points.'),
          outcomes: z
            .array(
              z.object({
                label: z.string().min(1).max(80).describe("Tier name, e.g. Hot"),
                min: z.number().int(),
                max: z.number().int(),
                tags: z.array(z.string().min(1).max(50)).max(10).optional().describe("Tags added for this tier (can start automations)"),
                message: z.string().max(1000).optional().describe("Thank-you message for this tier ({{score}}, {{outcome}})"),
                redirect_url: z.string().max(500).optional().describe("Full https:// link for this tier; {{score}} and {{outcome}} are filled in, e.g. https://…/book?assess_score={{score}}&assess_tier={{outcome}}"),
              }),
            )
            .max(10)
            .optional()
            .describe("Score ranges (tiers), checked in order: the first that holds the total wins. Replaces all outcomes."),
          score_field_key: z.string().max(80).nullable().optional().describe("A Number contact custom field to save the total in (null: none)"),
        })
        .optional()
        .describe("Scored assessment / quiz: points per answer and tiers with their own tags, message and redirect"),
      disqualify: z
        .object({
          rules: z.array(z.object({ field_id: z.string().max(40), equals: z.string().max(200) })).max(20).optional().describe("Any matching answer disqualifies the lead"),
          tags: z.array(z.string().min(1).max(50)).max(10).optional(),
          message: z.string().max(1000).optional(),
          redirect_url: z.string().max(500).optional().describe("Full https:// link for disqualified leads (empty string: none)"),
        })
        .optional()
        .describe("Disqualify rules (they win over scoring)"),
    })
    .optional();
  const toSpecFields = (fields: z.infer<typeof formFieldArg>[]): FormSpecField[] =>
    fields.map((f) => ({ id: f.id, kind: f.kind, label: f.label, required: f.required, placeholder: f.placeholder, options: f.options, scale: f.scale, customFieldKey: f.custom_field_key, param: f.param, showIf: f.show_if && { fieldId: f.show_if.field_id, equals: f.show_if.equals }, jumps: f.jumps }));
  const toSpecSettings = (s: z.infer<typeof formSettingsArg>): FormSpecSettings | undefined =>
    s && {
      submitLabel: s.submit_label,
      successMessage: s.success_message,
      redirectUrl: s.redirect_url === undefined ? undefined : s.redirect_url || null,
      tags: s.tags,
      metaEvent: s.meta_event,
      purpose: s.purpose,
      layout: s.layout,
      saveAnswers: s.save_answers,
      answersGroup: s.answers_group,
      saveFirstStep: s.save_first_step,
      validateLeads: s.validate_leads,
      aiCheck: s.ai_check,
      contactLink: s.contact_link,
      phoneCountry: s.phone_country === undefined ? undefined : s.phone_country ? s.phone_country.toUpperCase() : null,
      primaryColor: s.primary_color,
      theme: toTheme(s.theme),
      popup: toPopupHeader(s.popup_header),
      scoring: s.scoring && {
        enabled: s.scoring.enabled,
        points: s.scoring.points,
        outcomes: s.scoring.outcomes?.map((o) => ({ label: o.label, min: o.min, max: o.max, tags: o.tags, message: o.message, redirectUrl: o.redirect_url || null })),
        scoreFieldKey: s.scoring.score_field_key,
      },
      disqualify: s.disqualify && {
        rules: s.disqualify.rules?.map((r) => ({ fieldId: r.field_id, equals: r.equals })),
        tags: s.disqualify.tags,
        message: s.disqualify.message,
        redirectUrl: s.disqualify.redirect_url === undefined ? undefined : s.disqualify.redirect_url || null,
      },
    };
  /**
   * Adds a form to a funnel and reports the automations it now starts, with a warning when an automation it starts
   * is a draft or paused (the form would collect submissions with no deal or messages).
   */
  const addToFunnel = async (tx: Parameters<typeof addFormToFunnel>[0], subAccountId: string, funnelId: string, formId: string, wire: boolean) => {
    const { wired } = await addFormToFunnel(tx, subAccountId, funnelId, formId, { wire });
    const idle = await idleFormAutomations(tx, subAccountId, [formId]);
    if (!idle.length) return { automations_now_started_by_this_form: wired };
    return {
      automations_now_started_by_this_form: wired,
      warning: `The form takes submissions, but ${idle.map(idleAutomationText).join(" and ")}, so nothing runs for them yet (no deal, no messages). Publish the funnel (publish_funnel) or turn ${idle.length === 1 ? "it" : "them"} on (set_workflow_status) before sending traffic.`,
      inactive_automations: idle.map((x) => ({ id: x.id, name: x.name, status: x.status })),
    };
  };
  const formReply = async (f: FormRecord, sub: string, tx?: UserTx) => ({
    id: f.id,
    name: f.name,
    status: f.status,
    url: `${(tx ? await clientOrigins(tx, sub, { preferred: ctx.origin }) : await ctx.audience(sub)).links}/f/${f.id}`,
    fields: formInputNames(f.fields).map((x) => {
      const full = f.fields.find((y) => y.id === x.id);
      return {
        id: x.id,
        kind: x.kind,
        label: x.label,
        required: x.required,
        options: x.options.length ? x.options : undefined,
        input_name: x.inputName,
        also_accepted: x.alsoAccepted,
        ...(full?.showIf ? { show_if: { field_id: full.showIf.fieldId, equals: full.showIf.equals } } : {}),
        ...(full?.jumps?.length ? { jumps: full.jumps } : {}),
        ...(full?.kind === "rating" ? { scale: ratingScale(full) } : {}),
      };
    }),
    steps: f.fields.filter((x) => x.kind === "page_break").length + 1,
    /** The "New step" breaks (ids to keep them, and to jump to), with the field each comes after. */
    step_breaks: f.fields.flatMap((x, i) => (x.kind === "page_break" ? [{ id: x.id, title: x.label, after_field_id: f.fields[i - 1]?.id ?? null }] : [])),
    settings: {
      submit_label: f.settings.submitLabel,
      success_message: f.settings.successMessage,
      redirect_url: f.settings.redirectUrl,
      tags: f.settings.tags,
      meta_event: f.settings.metaEvent,
      purpose: f.settings.purpose,
      layout: f.settings.layout,
      answers_group: f.settings.answersGroup,
      save_first_step: f.settings.saveFirstStep,
      validate_leads: f.settings.validateLeads,
      ai_check: f.settings.aiCheck,
      contact_link: f.settings.contactLink,
      phone_country: f.settings.phoneCountry,
      primary_color: f.settings.primaryColor,
      theme: (({ matchPage, inputBg, inputBorder, inputText, buttonBg, buttonText, buttonBorder, buttonShadow, ...rest }) => ({
        ...rest,
        match_page: matchPage,
        input_bg: inputBg,
        input_border: inputBorder,
        input_text: inputText,
        button_bg: buttonBg,
        button_text: buttonText,
        button_border: buttonBorder,
        button_shadow: buttonShadow,
      }))(f.settings.theme),
      popup_header: (({ image, ...rest }) => ({ ...rest, image_url: image }))(f.settings.popup ?? {}),
      scoring: {
        enabled: f.settings.scoring.enabled,
        points: f.settings.scoring.points,
        outcomes: f.settings.scoring.outcomes.map((o) => ({ label: o.label, min: o.min, max: o.max, tags: o.tags, message: o.message, redirect_url: o.redirectUrl })),
        score_field_key: f.settings.scoring.scoreFieldKey,
      },
      disqualify: { rules: f.settings.disqualify.rules.map((r) => ({ field_id: r.fieldId, equals: r.equals })), tags: f.settings.disqualify.tags, message: f.settings.disqualify.message, redirect_url: f.settings.disqualify.redirectUrl },
    },
    headless_html: headlessFormSnippet(f.id, f.fields, f.settings.submitLabel),
    how_to_use:
      'On a website page (create_website_page) use <form data-asr-form="<id>"> with inputs named by input_name (no action attribute); the forms script is added automatically. Phone country: <phone input>_country (e.g. IN). Or add the form to a built page as a form section ({ "type": "form", "formId": "<id>" }), or share url.',
  });

  tool(
    "create_form",
    "Create a lead form: contact fields, questions, contact custom fields (by key), hidden link fields, steps (page_break), tags to add, a thank-you redirect, the Meta event, its look (settings.theme: colours, Google font, corners, button shadow, or match_page to take the page's look), the pop-up header (settings.popup_header: program title, bundle image, kicker, price → \"Get <title> for ₹<price>\"), and for assessments scoring (points per answer, tiers with their own tags, message and redirect) and disqualify rules. A funnel_id adds it to that funnel and points the funnel's form automations at it. Each submission becomes or updates a contact and starts \"Form submitted\" automations. Returns the form id and the exact input names (input_name) for a custom-designed page's <form data-asr-form>.",
    {
      ...subArg,
      name: z.string().min(1).max(120),
      fields: z.array(formFieldArg).min(1).max(60),
      settings: formSettingsArg,
      funnel_id: z.uuid().optional().describe("Add the form to this funnel (listed with its forms, paused and resumed with it). Without settings.theme the form gets match_page, so it takes the funnel pages' look."),
      wire_automations: z
        .boolean()
        .default(true)
        .describe("With funnel_id: the funnel's form automations (e.g. the one that creates the deal from the template's opt-in form) also start on this form"),
    },
    async ({ sub_account_id, name, fields, settings, funnel_id, wire_automations }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        // A funnel's form takes the look of the funnel's pages unless a theme is given.
        const spec = toSpecSettings(settings);
        const withTheme = funnel_id && !spec?.theme ? { ...spec, theme: { matchPage: true } } : spec;
        const form = await createFormFromSpec(tx, a.scope, { name, fields: toSpecFields(fields), settings: withTheme });
        if (!funnel_id) return formReply(form, a.scope.subAccountId, tx);
        return { ...(await formReply(form, a.scope.subAccountId, tx)), funnel_id, ...(await addToFunnel(tx, a.scope.subAccountId, funnel_id, form.id, wire_automations)) };
      });
    },
  );

  tool(
    "update_form",
    "Change a form: rename it, replace its whole field list (pass each kept field's id from get_form, so its saved answers stay linked), and/or change some settings (only those you pass). Returns the form with its input names.",
    { ...subArg, form_id: z.uuid(), name: z.string().min(1).max(120).optional(), fields: z.array(formFieldArg).min(1).max(60).optional(), settings: formSettingsArg },
    async ({ sub_account_id, form_id, name, fields, settings }) => {
      const a = await ctx.account(sub_account_id);
      if (name === undefined && fields === undefined && settings === undefined) throw new UserFacingError("Pass at least one of name, fields or settings.");
      return formReply(await ctx.as((tx) => updateFormFromSpec(tx, a.scope.subAccountId, form_id, { name, fields: fields && toSpecFields(fields), settings: toSpecSettings(settings) })), a.scope.subAccountId);
    },
  );

  tool(
    "add_form_to_funnel",
    "Add an existing form to a funnel (e.g. a custom sales or assessment form made after the funnel), so it's paused and resumed with it, and (wire_automations, default on) the funnel's form automations, such as the template's deal-creating one, also start on it. Returns the automations now started by the form, and a warning when one of them is a draft or paused (the form would take submissions but create no deal or messages until the funnel is published or the automation is turned on).",
    { ...subArg, funnel_id: z.uuid(), form_id: z.uuid(), wire_automations: z.boolean().default(true) },
    async ({ sub_account_id, funnel_id, form_id, wire_automations }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        if (!(await getForm(tx, a.scope.subAccountId, form_id))) throw new UserFacingError("No form with that id.");
        return { funnel_id, form_id, ...(await addToFunnel(tx, a.scope.subAccountId, funnel_id, form_id, wire_automations)) };
      });
    },
  );

  tool("get_form", "A form's fields (with ids and the input names a custom page's <form data-asr-form> uses), settings and a starting HTML snippet.", { ...subArg, form_id: z.uuid() }, async ({ sub_account_id, form_id }) => {
    const a = await ctx.account(sub_account_id);
    const f = await ctx.as((tx) => getForm(tx, a.scope.subAccountId, form_id));
    if (!f) throw new UserFacingError("No form with that id.");
    return formReply(f, a.scope.subAccountId);
  }, { readOnly: true });

  tool("list_form_submissions", "A form's latest submissions with the answers.", { ...subArg, form_id: z.uuid(), limit: z.number().int().min(1).max(500).default(50) }, async ({ sub_account_id, form_id, limit }) => {
    const a = await ctx.account(sub_account_id);
    const rows = await ctx.as((tx) => listSubmissions(tx, a.scope.subAccountId, form_id, limit));
    return (rows as { createdAt?: Date }[]).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
  }, { readOnly: true });

  tool(
    "get_form_stats",
    "A form's analytics for the last 7, 30 or 90 days (or `range`, or `from` and `to`): views, people who saw it, started it and sent it, submissions, conversion (submissions out of people who saw it), per day, and for forms with steps how many people reached each step. Views and steps are counted by the form on hosted links, embeds and pages (not previews).",
    { ...subArg, form_id: z.uuid(), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs },
    async ({ sub_account_id, form_id, days, range, from, to }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      return ctx.as(async (tx) => {
        const f = await getForm(tx, a.scope.subAccountId, form_id);
        if (!f) throw new UserFacingError("No form with that id.");
        const steps = formSteps(f.fields, {}, f.settings.layout);
        const s = await formStats(tx, a.scope.subAccountId, form_id, dates, steps.length);
        const conversion = formConversion(s);
        return {
          days: s.days,
          views: s.views,
          visitors: s.visitors,
          starts: s.starts,
          submissions: s.submissions,
          conversion_pct: conversion == null ? null : Math.round(conversion * 1000) / 10,
          by_day: s.byDay,
          steps: s.steps.map((x, i) => ({ step: x.step, title: steps[i]?.title ?? null, reached: x.reached })),
          sent_by_counted_visitors: s.submittedVisitors,
          url: `${ctx.origin}/s/${a.scope.subAccountId}/forms/${form_id}/analytics?${dateRangeQuery(dates)}`,
        };
      });
    },
    { readOnly: true },
  );
}
