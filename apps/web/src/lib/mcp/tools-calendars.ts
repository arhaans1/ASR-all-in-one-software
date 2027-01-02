import "server-only";
import {
  clientOrigins,
  addCalendarBlock,
  calendarZoomHosts,
  deleteCalendarBlock,
  listCalendarBlocks,
  createCalendar,
  deleteBookingMenu,
  getBookingMenu,
  listBookingMenus,
  saveBookingMenu,
  getCalendar,
  getCalendarConnection,
  googleConnectViaComposio,
  googleViaComposio,
  hostCalendarStatus,
  oauthApp,
  listCalendarMembers,
  listCalendars,
  listHostCandidates,
  parseNotifications,
  saveCalendarTeam,
  setCalendarStatus,
  updateCalendar,
  updateCalendarNotifications,
  UserFacingError,
  WEEKDAYS,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can create or change calendars.";
const hours = z.array(z.object({ start: z.string().describe("HH:MM"), end: z.string().describe("HH:MM") })).max(4);
const weekly = z.partialRecord(z.enum(WEEKDAYS), hours);
const templateRef = z.object({ name: z.string(), language: z.string(), params: z.array(z.string()).optional() }).nullable();

/** Everything create_calendar and update_calendar can set; only what's passed changes. */
const settings = {
  description: z.string().max(1000).nullable().optional(),
  duration_minutes: z.number().int().min(5).max(480).optional(),
  slot_interval_minutes: z.number().int().min(5).max(480).optional().describe("How often a time starts (on create, defaults to the duration)"),
  buffer_minutes: z.number().int().min(0).max(240).optional().describe("The gap kept free after each appointment, in minutes"),
  buffer_before_minutes: z
    .number()
    .int()
    .min(0)
    .max(240)
    .nullable()
    .optional()
    .describe("The gap kept free before each appointment, in minutes; null = the same as buffer_minutes"),
  min_notice_minutes: z.number().int().min(0).max(43200).optional(),
  max_days_ahead: z.number().int().min(1).max(365).optional(),
  timezone: z.string().optional().describe("IANA zone, e.g. Asia/Kolkata (defaults to the client account's)"),
  weekly_hours: weekly.optional().describe('Open hours per weekday, e.g. {"mon":[{"start":"10:00","end":"13:00"},{"start":"14:00","end":"18:00"}]}; a day left out is closed'),
  blocked_dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200).optional(),
  date_hours: z.record(z.string(), hours).optional().describe("YYYY-MM-DD → hours that replace that day's weekly hours ([] = closed)"),
  booking_questions: z
    .array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["text", "long", "choice"]), required: z.boolean().default(false), options: z.array(z.string()).default([]) }))
    .max(10)
    .optional()
    .describe("Extra questions after name, email and phone; ids are up to 12 lowercase letters or digits"),
  location: z.string().max(500).nullable().optional(),
  confirmation_message: z.string().max(1000).nullable().optional().describe("Shown on the booking page after someone books"),
  redirect_url: z.string().max(500).nullable().optional().describe("Free bookings on the calendar's own booking link: https page visitors go to once booked instead of the confirmation; null turns it off. Not needed for funnels: on a funnel page, a booking goes on to the funnel's next step (e.g. its thank-you page) by itself"),
  tags: z.array(z.string()).max(20).optional().describe("Added to the contact when they book"),
  blocked_tags: z.array(z.string()).max(20).optional().describe("Contacts with these tags can't book"),
  meeting_link: z.enum(["none", "google_meet", "zoom"]).optional(),
  auto_record_meetings: z.boolean().optional().describe("The meeting notetaker joins, records and transcribes every booking that has a Google Meet link, including those already booked"),
  product_id: z.uuid().nullable().optional().describe("Paid bookings: an active one-time product (null = free)"),
  seats_per_slot: z.number().int().min(1).max(500).optional().describe("Group bookings: people per time"),
  duration_options: z
    .array(z.number().int().min(5).max(480))
    .max(4)
    .nullable()
    .optional()
    .describe("Lengths to choose from: other lengths in minutes visitors can pick besides duration_minutes (e.g. [60, 90]; up to 4); the booking page then asks how long. [] or null = only duration_minutes. Not for group calendars (seats_per_slot > 1). Paid calendars charge the same price for every length"),
  max_per_day: z.number().int().min(1).max(100).nullable().optional().describe("Most bookings a day (1-100): once a day has this many, the booking page shows no more times that day; null = no limit. Staff can still book over it"),
  look_busy_percent: z.number().int().min(0).max(50).optional().describe("Look busy: the share of each day's open times (0-50 %) the booking page hides, always the same ones; 0 = off. Display only (hidden times stay bookable); not for group calendars"),
  host_name: z.string().max(120).nullable().optional().describe("The person shown on the booking page (\"Your host\"); null removes it"),
  host_photo_url: z.string().max(1000).nullable().optional().describe("https link to the host's photo on the booking page (e.g. from upload_media); null removes it"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional().describe("The calendar's colour in the Calendar view, like \"#4f46e5\"; null = the next colour in the palette"),
  event_title: z.string().max(200).nullable().optional().describe("Title of the event made in the host's connected Google or Outlook calendar and of the Zoom meeting, with fields {{contact.name}}, {{contact.first_name}}, {{contact.last_name}}, {{contact.email}}, {{contact.phone}}, {{calendar.name}}; null or \"\" = \"<calendar name>: <contact name>\""),
  invite_booker: z.boolean().optional().describe("Send calendar invite to the person who booked (on by default): they're a guest of the event in the host's connected Google or Outlook calendar, so they get the invite with the time and meeting link, and every move, change of host and cancellation. Needs a connected calendar and an email; for bookings made from then on"),
  extra_invitees: z.array(z.string().max(320)).max(20).optional().describe("Extra emails (e.g. the business owner) that get a copy of every booking on this calendar in their own calendar, moved and cancelled with it. Their copies are marked free, so they never block anyone's availability. Replaces the list ([] = nobody); for bookings made from then on"),
  status: z.enum(["active", "paused"]).optional(),
  team: z
    .object({
      kind: z.enum(["single", "round_robin", "collective"]),
      host: z.string().optional().describe("single: the host's user id or email (someone on the client's team, or already on one of its calendars)"),
      distribution: z.enum(["availability", "equal"]).optional(),
      assign_lead: z.enum(["always", "if_unowned", "off"]).optional(),
      lead_pipeline_id: z.uuid().nullable().optional(),
      visitors_pick_host: z.boolean().optional().describe("round_robin: the booking page lists the team by name and the visitor picks one or anyone available (names only, never emails); left out = unchanged"),
      members: z
        .array(z.object({ user: z.string().describe("User id or email"), priority: z.number().int().min(1).max(3).optional(), weekly_hours: weekly.nullable().optional() }))
        .max(50)
        .default([]),
    })
    .optional()
    .describe("Who takes the bookings: one host (single), round_robin, or collective (everyone attends). Replaces the team."),
  notifications: z
    .object({
      email: z.boolean().optional(),
      whatsapp: z.enum(["off", "qr", "api"]).optional(),
      confirmation: z.boolean().optional(),
      reminders: z.array(z.number().int()).max(3).optional().describe("Minutes before the start, e.g. [1440, 60]"),
      confirm_subject: z.string().optional(),
      confirm_body: z.string().optional(),
      reminder_subject: z.string().optional(),
      reminder_body: z.string().optional(),
      confirm_template: templateRef.optional(),
      reminder_template: templateRef.optional(),
      allow_cancel: z.boolean().optional(),
      allow_reschedule: z.boolean().optional(),
      manage_cutoff_hours: z.number().int().min(0).max(168).optional(),
    })
    .optional()
    .describe("Confirmation and reminder messages, and whether visitors can cancel or move; only what's passed changes"),
};
type Settings = { [K in keyof typeof settings]?: z.infer<(typeof settings)[K]> };

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Booking calendars as tools: the calendar settings page in one call. Admin-only like the app (the calendars
 * table's write policy is can_manage_sub_account); runs as the person, so RLS applies and the audit trigger logs it.
 */
export function calendarTools(tool: ToolFn, ctx: McpCtx) {
  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "calendars", { admin: ADMIN_ONLY });
    return a;
  }

  async function out(tx: UserTx, sub: string, calendarId: string) {
    const c = await getCalendar(tx, sub, calendarId);
    if (!c) throw new UserFacingError("No calendar with that id in this client account.");
    const team = await listCalendarMembers(tx, calendarId);
    const bookingUrl = `${(await clientOrigins(tx, sub, { preferred: ctx.origin })).links}/book/${c.id}`;
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      bookingUrl,
      embedCode: `<iframe src="${ctx.origin}/book/${c.id}?embed=1" style="width:100%;min-height:640px;border:0" title="${c.name.replace(/"/g, "&quot;")}"></iframe>`,
      settingsUrl: `${ctx.origin}/s/${sub}/calendars/${c.id}`,
      description: c.description,
      durationMinutes: c.durationMinutes,
      slotIntervalMinutes: c.slotIntervalMinutes,
      bufferMinutes: c.bufferMinutes,
      bufferBeforeMinutes: c.bufferBeforeMinutes ?? c.bufferMinutes,
      minNoticeMinutes: c.minNoticeMinutes,
      maxDaysAhead: c.maxDaysAhead,
      timezone: c.timezone,
      weeklyHours: c.weeklyHours,
      blockedDates: c.blockedDates,
      dateHours: c.dateHours,
      bookingQuestions: c.bookingQuestions,
      location: c.location,
      confirmationMessage: c.confirmationMessage,
      redirectUrl: c.redirectUrl,
      tags: c.tags,
      blockedTags: c.blockedTags,
      meetingLink: c.meetingLink,
      productId: c.productId,
      seatsPerSlot: c.seatsPerSlot,
      maxPerDay: c.maxPerDay,
      lookBusyPercent: c.lookBusyPercent,
      durationOptions: c.durationOptions ?? [],
      hostName: c.hostName,
      hostPhotoUrl: c.hostPhotoUrl,
      color: c.color,
      eventTitle: c.eventTitle,
      inviteBooker: c.inviteBooker,
      extraInvitees: c.extraInvitees,
      kind: c.kind,
      distribution: c.distribution,
      visitorsPickHost: c.visitorPicksHost,
      hostUserId: c.ownerUserId,
      team: team.map((m) => ({ userId: m.userId, name: m.name, email: m.email, priority: m.priority, weeklyHours: m.weeklyHours })),
      notifications: parseNotifications(c.notifications),
    };
  }

  /** Who can give bookings a calendar event / Meet / Zoom link (no tokens; read with the service role after the person's own read). */
  async function connections(cal: Awaited<ReturnType<typeof out>>, calendarProvider: string | null) {
    const [hosts, zoom] = await ctx.service((tx) => Promise.all([hostCalendarStatus(tx, cal.id), calendarZoomHosts(tx, cal.id)]));
    const hostIds = cal.kind === "single" ? (cal.hostUserId ? [cal.hostUserId] : []) : cal.team.map((m) => m.userId);
    const byUser = new Map(hosts.map((h) => [h.userId, h.connection]));
    const list = hostIds.map((userId) => ({ userId, calendar: byUser.get(userId) ?? null, zoom: zoom.includes(userId) }));
    const google = (c: string | null) => c === "google_direct" || c === "composio_google";
    return {
      calendar: calendarProvider,
      hosts: list,
      googleViaComposio: googleViaComposio(),
      googleConnectViaComposio: googleConnectViaComposio(),
      googleDirectAvailable: !!oauthApp("google"),
      meetReady: calendarProvider === "google" || (list.length > 0 && list.every((h) => google(h.calendar))),
      zoomReady: list.length > 0 && list.every((h) => h.zoom),
    };
  }

  /** Applies the settings in the order the app saves them: main settings, team, messages, then status. */
  async function apply(tx: UserTx, a: Awaited<ReturnType<typeof admin>>, calendarId: string, s: Settings, name?: string) {
    const sub = a.scope.subAccountId;
    const c = await getCalendar(tx, sub, calendarId);
    if (!c) throw new UserFacingError("No calendar with that id in this client account.");
    const main = defined({
      name,
      description: s.description,
      durationMinutes: s.duration_minutes,
      slotIntervalMinutes: s.slot_interval_minutes,
      bufferMinutes: s.buffer_minutes,
      bufferBeforeMinutes: s.buffer_before_minutes,
      minNoticeMinutes: s.min_notice_minutes,
      maxDaysAhead: s.max_days_ahead,
      timezone: s.timezone,
      weeklyHours: s.weekly_hours,
      blockedDates: s.blocked_dates,
      dateHours: s.date_hours,
      bookingQuestions: s.booking_questions,
      location: s.location,
      confirmationMessage: s.confirmation_message,
      redirectUrl: s.redirect_url,
      tags: s.tags,
      blockedTags: s.blocked_tags,
      meetingLink: s.meeting_link,
      autoRecordMeetings: s.auto_record_meetings,
      productId: s.product_id,
      seatsPerSlot: s.seats_per_slot,
      maxPerDay: s.max_per_day,
      lookBusyPercent: s.look_busy_percent,
      durationOptions: s.duration_options === undefined ? undefined : s.duration_options?.length ? s.duration_options : null,
      hostName: s.host_name,
      hostPhotoUrl: s.host_photo_url,
      color: s.color,
      eventTitle: s.event_title,
      inviteBooker: s.invite_booker,
      extraInvitees: s.extra_invitees,
    });
    if (Object.keys(main).length) {
      // The app always saves the whole form: start from what's stored, then the changes.
      await updateCalendar(tx, sub, calendarId, {
        name: c.name,
        description: c.description,
        durationMinutes: c.durationMinutes,
        slotIntervalMinutes: c.slotIntervalMinutes,
        bufferMinutes: c.bufferMinutes,
        minNoticeMinutes: c.minNoticeMinutes,
        maxDaysAhead: c.maxDaysAhead,
        timezone: c.timezone,
        weeklyHours: c.weeklyHours,
        blockedDates: c.blockedDates,
        location: c.location,
        confirmationMessage: c.confirmationMessage,
        tags: c.tags,
        blockedTags: c.blockedTags,
        meetingLink: c.meetingLink,
        ...main,
      });
    }
    if (s.team) {
      const people = await listHostCandidates(tx, sub);
      const who = (ref: string) => {
        const key = ref.trim().toLowerCase();
        const p = people.find((x) => x.userId === ref || (x.email && x.email.toLowerCase() === key));
        if (!p) throw new UserFacingError(`"${ref}" isn't on this client's team (list_team shows who is).`);
        return p.userId;
      };
      await saveCalendarTeam(tx, a.scope, calendarId, {
        kind: s.team.kind,
        ...(s.team.host ? { ownerUserId: who(s.team.host) } : {}),
        distribution: s.team.distribution,
        assignLead: s.team.assign_lead,
        leadPipelineId: s.team.lead_pipeline_id ?? null,
        ...(s.team.visitors_pick_host !== undefined ? { visitorPicksHost: s.team.visitors_pick_host } : {}),
        members: (s.team.members ?? []).map((m) => ({ userId: who(m.user), priority: m.priority ?? 2, weeklyHours: m.weekly_hours ?? null })),
      });
    }
    if (s.notifications) {
      const n = s.notifications;
      await updateCalendarNotifications(tx, sub, calendarId, {
        ...parseNotifications(c.notifications),
        ...defined({
          email: n.email,
          whatsapp: n.whatsapp,
          confirmation: n.confirmation,
          reminders: n.reminders,
          confirmSubject: n.confirm_subject,
          confirmBody: n.confirm_body,
          reminderSubject: n.reminder_subject,
          reminderBody: n.reminder_body,
          confirmTemplate: n.confirm_template,
          reminderTemplate: n.reminder_template,
          allowCancel: n.allow_cancel,
          allowReschedule: n.allow_reschedule,
          manageCutoffHours: n.manage_cutoff_hours,
        }),
      });
    }
    if (s.status) await setCalendarStatus(tx, sub, calendarId, s.status);
  }

  tool(
    "get_calendar",
    "A calendar's full settings (including inviteBooker, the calendar invite to the person who booked, and extraInvitees, the emails that get a copy of every booking), team and messages, with its booking link and embed code. `connections` says which hosts have their own calendar connected and how (google_direct: ASR's Google app; composio_google: a Google Calendar connected earlier through Composio, still used until the host reconnects (new connections use ASR's Google app) or disconnects; microsoft), whether each has Zoom, and whether bookings get a Meet / Zoom link.",
    { ...subArg, calendar_id: z.uuid() },
    async ({ sub_account_id, calendar_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      const [cal, own] = await ctx.as(async (tx) => [await out(tx, a.scope.subAccountId, calendar_id), await getCalendarConnection(tx, a.scope.subAccountId, calendar_id)] as const);
      return { ...cal, connections: await connections(cal, own?.provider ?? null) };
    },
    { readOnly: true },
  );

  tool(
    "create_calendar",
    "Create a booking calendar with its settings in one call: duration, hours and time zone, booking questions, confirmation message, team (one host, round robin or collective) and messages. Idempotent: if a calendar with this name exists, the settings passed are applied to it instead (created: false). Returns the id, booking link (/book/<id>) and embed code.",
    { ...subArg, name: z.string().trim().min(1).max(120), ...settings },
    async ({ sub_account_id, name, ...s }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listCalendars(tx, sub)).find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
        const id = existing?.id ?? (await createCalendar(tx, { ...a.scope, timezone: s.timezone ?? a.subAccount?.timezone }, name));
        // A new calendar's times start every <duration> unless told otherwise.
        const first = !existing && s.duration_minutes && !s.slot_interval_minutes ? { slot_interval_minutes: s.duration_minutes } : {};
        await apply(tx, a, id, { ...s, ...first });
        return { created: !existing, ...(await out(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_calendar",
    "Change a calendar's name or settings (only what's passed changes; team replaces the whole team). Returns the calendar with its booking link and embed code.",
    { ...subArg, calendar_id: z.uuid(), name: z.string().trim().min(1).max(120).optional(), ...settings },
    async ({ sub_account_id, calendar_id, name, ...s }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await apply(tx, a, calendar_id, s, name);
        return out(tx, a.scope.subAccountId, calendar_id);
      });
    },
  );

  // ── Booking menus (docs/CALENDARS.md "Booking menus") ──
  const menuOut = (sub: string, links: string | null, m: { id: string; name: string; description: string | null; calendarIds: string[]; status: string }) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    calendar_ids: m.calendarIds,
    status: m.status,
    url: `${links}/book/menu/${m.id}`,
    embed_code: `<iframe src="${ctx.origin}/book/menu/${m.id}?embed=1" style="width:100%;min-height:640px;border:0" title="${m.name.replace(/"/g, "&quot;")}"></iframe>`,
    settings_url: `${ctx.origin}/s/${sub}/calendars?tab=calendars`,
  });

  tool(
    "list_booking_menus",
    "The client account's booking menus: pages that list several calendars (each opens its own booking page), with their links. Paused calendars stay in a menu but aren't shown until they're open again.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      const sub = a.scope.subAccountId;
      const { links } = await ctx.audience(sub);
      return { menus: (await ctx.as((tx) => listBookingMenus(tx, sub))).map((m) => menuOut(sub, links, m)) };
    },
    { readOnly: true },
  );

  tool(
    "save_booking_menu",
    "Create a booking menu (no menu_id) or replace one's settings: a name, an optional description and up to 20 of the account's calendars in the order shown (calendar ids from list_calendars). status inactive turns its link off. Returns the menu with its link and embed code.",
    {
      ...subArg,
      menu_id: z.uuid().optional(),
      name: z.string().trim().min(1).max(120),
      description: z.string().max(2000).nullable().optional(),
      calendar_ids: z.array(z.uuid()).max(20),
      status: z.enum(["active", "inactive"]).default("active"),
    },
    async ({ sub_account_id, menu_id, name, description, calendar_ids, status }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const id = await saveBookingMenu(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { name, description: description ?? null, calendarIds: calendar_ids, status }, menu_id);
        return menuOut(sub, (await clientOrigins(tx, sub, { preferred: ctx.origin })).links, (await getBookingMenu(tx, sub, id))!);
      });
    },
  );

  tool(
    "delete_booking_menu",
    "Delete a booking menu (admins): its link stops working; the calendars stay. Ask the user first; to turn the link off for now, save it with status inactive.",
    { ...subArg, menu_id: z.uuid() },
    async ({ sub_account_id, menu_id }) => {
      const a = await admin(sub_account_id);
      const deleted = await ctx.as((tx) => deleteBookingMenu(tx, a.scope.subAccountId, menu_id));
      if (!deleted) throw new UserFacingError("No booking menu with that id in this client account.");
      return { deleted };
    },
    { destructive: true },
  );

  // Blocking off time (docs/CALENDARS.md "Blocking off time").
  const blockOut = (b: Awaited<ReturnType<typeof listCalendarBlocks>>[number]) => ({
    id: b.id,
    calendar_id: b.calendarId,
    calendar: b.calendarName,
    user_id: b.userId,
    person: b.userName,
    title: b.title,
    starts_at: b.startsAt.toISOString(),
    ends_at: b.endsAt.toISOString(),
  });

  tool(
    "list_blocked_times",
    "Time blocked off in the client account (a calendar, or a team member on every calendar they host or are on) that booking pages leave out. Default: from now for 31 days; at most 92 days.",
    { ...subArg, from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() },
    async ({ sub_account_id, from, to }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      const start = from ? new Date(from) : new Date();
      const end = to ? new Date(to) : new Date(start.getTime() + 31 * 86_400_000);
      if (end.getTime() <= start.getTime() || end.getTime() - start.getTime() > 92 * 86_400_000) throw new UserFacingError("Give a range of up to 92 days, with to after from.");
      const sub = a.scope.subAccountId;
      return { blocks: (await ctx.as((tx) => listCalendarBlocks(tx, sub, start, end))).map(blockOut) };
    },
    { readOnly: true },
  );

  tool(
    "block_off_time",
    "Block off time so booking pages don't offer it (the team can still book over it): a calendar (calendar_id, admins) or a team member on every calendar of this account they host or are on (user_id; default: you; admins can block anyone, everyone else only themselves). starts_at / ends_at are ISO times with an offset, at most 31 days apart. Person ids from list_account_people.",
    {
      ...subArg,
      calendar_id: z.uuid().optional(),
      user_id: z.uuid().optional(),
      title: z.string().max(120).optional(),
      starts_at: z.iso.datetime({ offset: true }),
      ends_at: z.iso.datetime({ offset: true }),
    },
    async ({ sub_account_id, calendar_id, user_id, title, starts_at, ends_at }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      if (calendar_id && user_id) throw new UserFacingError("Give either calendar_id or user_id, not both.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const id = await addCalendarBlock(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { calendarId: calendar_id ?? null, userId: calendar_id ? null : (user_id ?? ctx.userId), title: title ?? null, startsAt: starts_at, endsAt: ends_at });
        const start = new Date(starts_at);
        const [row] = (await listCalendarBlocks(tx, sub, start, new Date(ends_at))).filter((b) => b.id === id);
        return row ? blockOut(row) : { id };
      });
    },
  );

  tool(
    "delete_blocked_time",
    "Remove a blocked time (block_id from list_blocked_times) so booking pages offer that time again. Admins remove any; everyone else only their own.",
    { ...subArg, block_id: z.uuid() },
    async ({ sub_account_id, block_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars");
      const deleted = await ctx.as((tx) => deleteCalendarBlock(tx, a.scope.subAccountId, block_id));
      if (!deleted) throw new UserFacingError("No blocked time with that id that you can remove in this client account.");
      return { deleted };
    },
    { destructive: true },
  );
}
