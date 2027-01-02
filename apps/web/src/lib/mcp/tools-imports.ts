import "server-only";
import { bookAppointmentForContact, DEAL_IMPORT_BATCH_MAX, REPEAT_EVERY, REPEAT_TIMES_MAX, disconnectCalendar, IMPORT_BATCH_MAX, importContacts, importOpportunities, normalizeContactPhones, pushAppointment, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Contacts → Import and Opportunities → Import as tools: the AI app maps the spreadsheet's columns and sends the rows
 * (up to 500 per call, like one batch of the import wizard). Same checks as the wizard (the module in the plan and
 * turned on for the person) and the same core functions, as the person (RLS): bad rows are reported by line and the
 * rest still import; updates only fill in values the row has. Also the team's own calendar actions that had no tool:
 * booking a contact outside the booking hours, and disconnecting a calendar's Google / Outlook sync.
 */
export function importTools(tool: ToolFn, ctx: McpCtx) {
  const text = (max: number) => z.string().max(max).optional();
  const num = z.union([z.string().max(40), z.number()]).optional();
  const custom = z.record(z.string().max(64), z.string().max(5000)).optional().describe("Custom fields by key (list_custom_fields)");

  tool(
    "import_contacts",
    `Import contacts from a spreadsheet, like Contacts → Import: map its columns to these fields and send up to ${IMPORT_BATCH_MAX} rows per call (more: call again with the next rows and first_line). A row needs an email or a phone; a row whose email or phone number (any format) matches a contact (or an earlier row) is skipped or, with on_duplicate "update", fills in that contact's empty values and adds its tags; found by the number with another email, that email is kept as another email of theirs. Phones without a country code get the account's country code. Returns created, updated, skipped and errors by line. Ask the user before importing.`,
    {
      ...subArg,
      rows: z
        .array(
          z.object({
            first_name: text(100),
            last_name: text(100),
            full_name: text(200).describe("Used when there's no first / last name: split at the first space"),
            email: text(320),
            phone: text(40),
            company_name: text(200),
            source: text(100),
            tags: text(1000).describe("Comma-separated"),
            custom,
          }),
        )
        .min(1)
        .max(IMPORT_BATCH_MAX),
      on_duplicate: z.enum(["skip", "update"]).default("skip"),
      add_tags: z.array(z.string().max(50)).max(10).default([]).describe("Tags added to every imported contact, e.g. imported-dec-2026"),
      first_line: z.number().int().min(1).default(2).describe("The spreadsheet line of the first row, for error messages (default 2: after the header)"),
    },
    async ({ sub_account_id, rows, on_duplicate, add_tags, first_line }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      const mapped = rows.map((r, i) => ({
        line: first_line + i,
        firstName: r.first_name,
        lastName: r.last_name,
        fullName: r.full_name,
        email: r.email,
        phone: r.phone,
        companyName: r.company_name,
        source: r.source,
        tags: r.tags,
        custom: r.custom,
      }));
      return ctx.as((tx) => importContacts(tx, { ...a.scope, userId: ctx.userId }, mapped, { onDuplicate: on_duplicate, addTags: add_tags }));
    },
  );

  tool(
    "import_opportunities",
    `Import deals into a pipeline from a spreadsheet, like Opportunities → Import: up to ${DEAL_IMPORT_BATCH_MAX} rows per call. Each row finds its contact by email, then phone; with create_contacts (needs the Import contacts permission) a missing contact is added. stage is matched by name (empty: the first stage), status is open / won / lost / abandoned (default open), value like "₹1,25,000". A row whose contact already has a deal of the same name in the pipeline is skipped or updated (on_duplicate). Returns created, updated, skipped, contactsCreated and errors by line. Ask the user before importing.`,
    {
      ...subArg,
      pipeline_id: z.uuid(),
      rows: z
        .array(
          z.object({
            title: text(200).describe("The deal's name (empty: the contact's name)"),
            stage: text(100),
            status: text(20),
            value: num,
            currency: text(3),
            lost_reason: text(200),
            full_name: text(200),
            first_name: text(100),
            last_name: text(100),
            email: text(320),
            phone: text(40),
            company_name: text(200),
            custom: z.record(z.string().max(64), z.string().max(5000)).optional().describe("Deal custom fields by key"),
          }),
        )
        .min(1)
        .max(DEAL_IMPORT_BATCH_MAX),
      on_duplicate: z.enum(["skip", "update"]).default("skip"),
      create_contacts: z.boolean().default(true),
      add_tags: z.array(z.string().min(1).max(50)).max(5).default([]).describe("Tags on contacts this import adds"),
      first_line: z.number().int().min(1).default(2),
    },
    async ({ sub_account_id, pipeline_id, rows, on_duplicate, create_contacts, add_tags, first_line }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "opportunities");
      const mapped = rows.map((r, i) => ({
        line: first_line + i,
        title: r.title,
        stage: r.stage,
        status: r.status,
        value: r.value === undefined ? undefined : String(r.value),
        currency: r.currency,
        lostReason: r.lost_reason,
        fullName: r.full_name,
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        phone: r.phone,
        companyName: r.company_name,
        custom: r.custom,
      }));
      return ctx.as((tx) =>
        importOpportunities(tx, { ...a.scope, userId: ctx.userId }, mapped, { pipelineId: pipeline_id, onDuplicate: on_duplicate, createContacts: create_contacts, addTags: add_tags }),
      );
    },
  );

  tool(
    "fix_contact_phones",
    "Contacts → Import → Fix phone number formats (admins): numbers saved without a country code (like 98765 43210) become +91 98765 43210 so WhatsApp works; numbers that start with + only lose spaces and dashes. apply false (default) only previews: how many would change, with examples. Ask the user before apply: true.",
    { ...subArg, apply: z.boolean().default(false) },
    async ({ sub_account_id, apply }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts", { admin: "Only admins can do this." });
      const r = await ctx.as((tx) => normalizeContactPhones(tx, a.scope.subAccountId, { apply }));
      return { applied: apply, ...r };
    },
  );

  tool(
    "book_appointment_for_contact",
    "The team books an appointment for an existing contact (Calendars → Book for a contact; needs \"Book and move appointments\"). Unlike book_appointment it isn't held to the booking hours, notice period or a paused calendar and takes no payment, but a time that clashes with another booking is refused. host_user_id: who it's with, for round robin calendars. send_confirmation (default true) sends the usual confirmation and reminders. repeat_every + repeat_times book the same time again every week / 2 weeks / 4 weeks / month, repeat_times bookings in all (2 to 12): all or nothing if one clashes, one confirmation (for the first), each gets its reminders. duration_minutes: how long (5 to 480, default the calendar's length; group calendars keep their own). Adds them to the connected Google / Outlook calendar. Ask the user first.",
    {
      ...subArg,
      calendar_id: z.uuid(),
      contact_id: z.uuid(),
      starts_at: z.iso.datetime({ offset: true }).describe("e.g. 2026-12-20T15:30:00+05:30"),
      host_user_id: z.uuid().nullable().default(null),
      notes: z.string().max(2000).default(""),
      send_confirmation: z.boolean().default(true),
      repeat_every: z.enum(REPEAT_EVERY).nullable().default(null),
      repeat_times: z.number().int().min(2).max(REPEAT_TIMES_MAX).nullable().default(null),
      duration_minutes: z.number().int().min(5).max(480).nullable().default(null),
    },
    async ({ sub_account_id, calendar_id, contact_id, starts_at, host_user_id, notes, send_confirmation, repeat_every, repeat_times, duration_minutes }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      if (a.level !== "platform_admin" && !a.permissions?.includes("calendars.book")) throw new UserFacingError("You don't have permission to book appointments.");
      const r = await ctx.as((tx) =>
        bookAppointmentForContact(tx, { subAccountId: a.scope.subAccountId, userId: ctx.userId }, {
          calendarId: calendar_id,
          contactId: contact_id,
          startsAt: new Date(starts_at),
          hostUserId: host_user_id,
          notes,
          sendConfirmation: send_confirmation,
          durationMinutes: duration_minutes ?? null,
          repeat: repeat_every ? { every: repeat_every, times: repeat_times ?? 4 } : null,
        }),
      );
      const syncs: string[] = [];
      for (const id of r.appointmentIds) {
        try {
          syncs.push(await ctx.service((tx) => pushAppointment(tx, id)));
        } catch {
          syncs.push("failed");
        }
      }
      return {
        appointment_id: r.appointmentId,
        ...(r.appointmentIds.length > 1 ? { appointment_ids: r.appointmentIds } : {}),
        calendar: r.calendarName,
        calendar_sync: syncs.length > 1 ? syncs : syncs[0],
      };
    },
  );

  tool(
    "disconnect_calendar_sync",
    "Disconnect a calendar's Google / Outlook sync (the calendar's own connection). Bookings stay; new ones aren't added to that calendar any more.",
    { ...subArg, calendar_id: z.uuid() },
    async ({ sub_account_id, calendar_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      await ctx.as((tx) => disconnectCalendar(tx, a.scope.subAccountId, calendar_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
