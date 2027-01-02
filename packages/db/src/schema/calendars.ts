import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** Weekly opening hours in the calendar's time zone: { mon: [{ start: "09:00", end: "17:00" }], … }. */
export type WeeklyHours = Partial<Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", { start: string; end: string }[]>>;

/** Hours for particular dates (YYYY-MM-DD, calendar time zone) that replace that weekday's hours; [] = closed all day. */
export type DateHours = Record<string, { start: string; end: string }[]>;
/** A question on the booking form (parsed by @asr/core calendars). */
export type BookingQuestion = { id: string; label: string; kind: "text" | "long" | "choice"; required: boolean; options: string[] };
/** The visitor's answers, with the question's wording at the time. */
export type BookingAnswer = { id: string; label: string; value: string };

/** A bookable calendar (e.g. "Free consultation, 30 min"). Visitors book through app.book_appointment(). */
export const calendars = pgTable(
  "calendars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    description: text("description"),
    durationMinutes: integer("duration_minutes").notNull().default(30),
    slotIntervalMinutes: integer("slot_interval_minutes").notNull().default(30),
    /** The gap kept free after each appointment (docs/CALENDARS.md "Gaps before and after"). */
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
    /** The gap kept free before each appointment; null = the same as the gap after (as before the two were split). */
    bufferBeforeMinutes: integer("buffer_before_minutes"),
    minNoticeMinutes: integer("min_notice_minutes").notNull().default(120),
    maxDaysAhead: integer("max_days_ahead").notNull().default(30),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    weeklyHours: jsonb("weekly_hours").$type<WeeklyHours>().notNull().default({}),
    /** Dates (YYYY-MM-DD, calendar time zone) with no availability, e.g. holidays. */
    blockedDates: text("blocked_dates").array().notNull().default(sql`'{}'::text[]`),
    /** Date-specific hours (docs/CALENDARS.md "Date-specific hours"): replace the weekly hours on those dates. */
    dateHours: jsonb("date_hours").$type<DateHours>().notNull().default({}),
    /** Extra questions on the booking form (after name, email, phone). */
    bookingQuestions: jsonb("booking_questions").$type<BookingQuestion[]>().notNull().default([]),
    location: text("location"),
    confirmationMessage: text("confirmation_message"),
    /** Free bookings: the https page the visitor goes to once booked (e.g. a funnel's thank-you page) instead of the confirmation. */
    redirectUrl: text("redirect_url"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** Contacts with any of these tags (e.g. "disqualified") can't book online. */
    blockedTags: text("blocked_tags").array().notNull().default(sql`'{}'::text[]`),
    /**
     * Paid bookings: a one-time product the visitor pays before the booking is confirmed (the slot is held
     * for 30 minutes). Foreign key in SQL (0201), cleared when the product is deleted.
     */
    productId: uuid("product_id"),
    status: text("status").notNull().default("active"),
    /** Confirmation and reminder messages, and the visitor's cancel / reschedule link (parsed by @asr/core calendar-notifications). */
    notifications: jsonb("notifications").$type<Record<string, unknown>>().notNull().default({}),
    /** "single": one person's calendar. "round_robin": bookings are shared out among calendar_members. */
    kind: text("kind").notNull().default("single"),
    /** Round robin: "availability" (priority, then whoever was booked least recently) or "equal" (fewest bookings in 30 days). */
    distribution: text("distribution").notNull().default("availability"),
    /**
     * Round robin (docs/CALENDARS.md "Visitors pick who they meet"): the booking page lists the team by name and the
     * visitor picks one of them or anyone available. Off: names stay private and the calendar picks.
     */
    visitorPicksHost: boolean("visitor_picks_host").notNull().default(false),
    /** "google_meet": each booking gets a Meet link, made in the host's (or the calendar's) Google calendar. */
    meetingLink: text("meeting_link").notNull().default("none"),
    /**
     * "Auto-record meetings" (docs/NOTETAKER.md): the notetaker joins every booking that has a Google Meet link. Database
     * triggers keep its schedule in step with the bookings.
     */
    autoRecordMeetings: boolean("auto_record_meetings").notNull().default(false),
    /**
     * Group bookings (docs/CALENDARS.md "Group bookings"): how many people can book the same time (1 = one booking
     * per time). One-person calendars only; the database (app.appointment_seats trigger) keeps each time within it.
     */
    seatsPerSlot: integer("seats_per_slot").notNull().default(1),
    /**
     * Most bookings a day (docs/CALENDARS.md "Most bookings a day"): once a day in the calendar's time zone has this
     * many bookings, visitors can't book or move into it (app.appointment_day_limit trigger). Null = no limit.
     */
    maxPerDay: integer("max_per_day"),
    /**
     * "Look busy": the share of open times (0 to 50 %) the booking page hides each day, the same ones on every visit
     * (docs/CALENDARS.md "Look busy"). Display only: the times stay bookable.
     */
    lookBusyPercent: integer("look_busy_percent").notNull().default(0),
    /** Its colour in the Calendar view (docs/CALENDARS.md "Calendar colours"): "#rrggbb", or null for the next one in the palette. */
    color: text("color"),
    /**
     * The title of the event made in a connected Google or Outlook calendar, and of the Zoom meeting (docs/CALENDARS.md
     * "Event title"), with {{contact.name}}-style fields; null = "<calendar name>: <contact name>".
     */
    eventTitle: text("event_title"),
    /**
     * "Send calendar invite to the person who booked" (docs/CALENDARS.md "Calendar invites"): they are a guest of the
     * Google / Outlook event, which sends them the invite, its changes and its cancellation.
     */
    inviteBooker: boolean("invite_booker").notNull().default(true),
    /** Addresses that get a copy of every booking in their calendar, as free time (docs/CALENDARS.md "Extra invitees"). */
    extraInvitees: text("extra_invitees").array().notNull().default(sql`'{}'::text[]`),
    /**
     * Lengths to choose from (docs/CALENDARS.md "Lengths to choose from"): other lengths in minutes a visitor can pick
     * besides `durationMinutes`, up to 4. Only for one booking per time (not group calendars). Null = only the one.
     */
    durationOptions: integer("duration_options").array(),
    /**
     * Round robin lead assignment (docs/CALENDARS.md "Assigning the lead"): whether the booked team member becomes the
     * contact's owner and the deal's owner. "if_unowned" (default): only when the contact (or deal) has no owner yet;
     * "always": also replaces an existing owner; "off": the booking alone is assigned. Done by app.assign_booking_lead.
     */
    assignLead: text("assign_lead").notNull().default("if_unowned"),
    /** The pipeline whose open deal gets the booked team member (null: the contact's open deals on any pipeline). Foreign key in SQL. */
    leadPipelineId: uuid("lead_pipeline_id"),
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** The person shown on the public booking page (docs/CALENDARS.md "Booking page"): their name and an https photo. */
    hostName: text("host_name"),
    hostPhotoUrl: text("host_photo_url"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "calendars_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("calendars_id_sub_account_key").on(t.id, t.subAccountId),
    check("calendars_status_check", sql`${t.status} in ('active', 'paused')`),
    check("calendars_kind_check", sql`${t.kind} in ('single', 'round_robin', 'collective')`),
    check("calendars_distribution_check", sql`${t.distribution} in ('availability', 'equal')`),
    check("calendars_seats_check", sql`${t.seatsPerSlot} between 1 and 500 and (${t.seatsPerSlot} = 1 or ${t.kind} = 'single')`),
    check("calendars_max_per_day_check", sql`${t.maxPerDay} is null or ${t.maxPerDay} between 1 and 100`),
    check("calendars_look_busy_check", sql`${t.lookBusyPercent} between 0 and 50`),
    check("calendars_event_title_check", sql`${t.eventTitle} is null or char_length(${t.eventTitle}) between 1 and 200`),
    check("calendars_extra_invitees_check", sql`cardinality(${t.extraInvitees}) <= 20`),
    check("calendars_color_check", sql`${t.color} is null or ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check(
      "calendars_duration_options_check",
      sql`${t.durationOptions} is null or (cardinality(${t.durationOptions}) between 1 and 4 and 5 <= all(${t.durationOptions}) and 480 >= all(${t.durationOptions}))`,
    ),
    check("calendars_assign_lead_check", sql`${t.assignLead} in ('always', 'if_unowned', 'off')`),
    check("calendars_host_check", sql`(${t.hostName} is null or char_length(${t.hostName}) <= 120) and (${t.hostPhotoUrl} is null or (${t.hostPhotoUrl} ~* '^https://' and char_length(${t.hostPhotoUrl}) <= 1000))`),
    check("calendars_buffer_before_check", sql`${t.bufferBeforeMinutes} is null or ${t.bufferBeforeMinutes} between 0 and 240`),
    check("calendars_meeting_link_check", sql`${t.meetingLink} in ('none', 'google_meet', 'zoom')`),
    check(
      "calendars_numbers_check",
      sql`${t.durationMinutes} between 5 and 480 and ${t.slotIntervalMinutes} between 5 and 480 and ${t.bufferMinutes} between 0 and 240
        and ${t.minNoticeMinutes} between 0 and 43200 and ${t.maxDaysAhead} between 1 and 365`,
    ),
    index("calendars_sub_account_idx").on(t.subAccountId),
  ],
);

/** A booked time. Overlapping "booked" appointments on one calendar are rejected by the database. */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    calendarId: uuid("calendar_id").notNull(),
    contactId: uuid("contact_id"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("booked"),
    notes: text("notes"),
    /** "booking page" or "team". */
    source: text("source").notNull().default("team"),
    /** The event created for this appointment in the connected Google / Outlook calendar. */
    externalEventId: text("external_event_id"),
    /** The separate "free" event in that same calendar that carries the calendar's extra invitees. */
    copyEventId: text("copy_event_id"),
    /** The email and name given on the booking page (the contact's own may differ); null for bookings made by the team. */
    bookerEmail: text("booker_email"),
    bookerName: text("booker_name"),
    /** Round robin: the team member this booking went to. */
    assignedUserId: uuid("assigned_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** The Google Meet or Zoom join link made for this booking. */
    meetingUrl: text("meeting_url"),
    /** "zoom": a Zoom meeting was made for this booking (id kept as text; Zoom ids exceed 32 bits). */
    meetingProvider: text("meeting_provider"),
    meetingExternalId: text("meeting_external_id"),
    /** Only this person may start the Zoom meeting (the start link is fetched fresh, never stored). */
    meetingHostUserId: uuid("meeting_host_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** Whose own calendar holds the external event (null: the booking calendar's connection). */
    externalOwnerUserId: uuid("external_owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** Last time the runner checked the external event for a move made over there (two-way sync). */
    externalCheckedAt: timestamp("external_checked_at", { withTimezone: true }),
    /** Messages already sent for this booking ("confirmation", "r:1440", …); cleared when it moves. */
    remindersSent: text("reminders_sent").array().notNull().default(sql`'{}'::text[]`),
    /** The site the visitor booked on, for their manage link. */
    origin: text("origin"),
    /** Paid bookings on a funnel page: the funnel's next step (on the site they booked on), where they go once paid. */
    afterUrl: text("after_url"),
    rescheduledAt: timestamp("rescheduled_at", { withTimezone: true }),
    /** Why it was cancelled (optional; the visitor's manage link, the team or the MCP tool). Cleared when it's booked again. */
    cancelReason: text("cancel_reason"),
    /** Paid bookings: the checkout order; the booking is "pending_payment" until it's paid. Foreign key in SQL (0201). */
    orderId: uuid("order_id"),
    /** The visitor's tracking when this was made (native tracker, T5): the same keys as the contact's Tracking details. */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
    /** Answers to the calendar's booking questions. */
    answers: jsonb("answers").$type<BookingAnswer[]>().notNull().default([]),
    /** Set by the database: booked on a group calendar, so other bookings may share its time (up to the seats). */
    sharedSlot: boolean("shared_slot").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "appointments_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({ name: "appointments_calendar_fk", columns: [t.calendarId, t.subAccountId], foreignColumns: [calendars.id, calendars.subAccountId] }).onDelete("cascade"),
    check("appointments_status_check", sql`${t.status} in ('booked', 'pending_payment', 'cancelled', 'completed', 'no_show')`),
    index("appointments_order_idx").on(t.orderId).where(sql`${t.orderId} is not null`),
    check("appointments_time_check", sql`${t.endsAt} > ${t.startsAt}`),
    index("appointments_calendar_time_idx").on(t.calendarId, t.startsAt),
    index("appointments_sub_account_time_idx").on(t.subAccountId, t.startsAt),
    index("appointments_contact_idx").on(t.contactId),
    index("appointments_assigned_time_idx").on(t.assignedUserId, t.startsAt),
  ],
);

/**
 * A booking calendar's link to a Google or Microsoft (Outlook) calendar: busy times there block
 * slots here, and bookings are added there. Tokens are encrypted by the app; the token columns
 * aren't readable through the API roles.
 */
export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    calendarId: uuid("calendar_id").notNull(),
    provider: text("provider").notNull(),
    accountEmail: text("account_email").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    encryptedAccessToken: text("encrypted_access_token"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    connectedBy: uuid("connected_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "calendar_connections_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "calendar_connections_calendar_fk", columns: [t.calendarId, t.subAccountId], foreignColumns: [calendars.id, calendars.subAccountId] }).onDelete("cascade"),
    unique("calendar_connections_calendar_key").on(t.calendarId),
    check("calendar_connections_provider_check", sql`${t.provider} in ('google', 'microsoft')`),
  ],
);

/**
 * A team member on a round-robin calendar. `weeklyHours` null means the calendar's own hours.
 * Priority 1 (high) to 3 (low) decides who gets a booking when several are free.
 */
export const calendarMembers = pgTable(
  "calendar_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    calendarId: uuid("calendar_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    priority: integer("priority").notNull().default(2),
    weeklyHours: jsonb("weekly_hours").$type<WeeklyHours>(),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "calendar_members_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "calendar_members_calendar_fk", columns: [t.calendarId, t.subAccountId], foreignColumns: [calendars.id, calendars.subAccountId] }).onDelete("cascade"),
    unique("calendar_members_calendar_user_key").on(t.calendarId, t.userId),
    check("calendar_members_priority_check", sql`${t.priority} between 1 and 3`),
    index("calendar_members_user_idx").on(t.userId),
  ],
);

/**
 * A person's own Google or Microsoft calendar, connected once and used for every calendar they
 * host: their busy times block slots, and their bookings (with Meet links) go into it. Tokens are
 * encrypted by the app and not readable through the API roles.
 */
export const userCalendarConnections = pgTable(
  "user_calendar_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    accountEmail: text("account_email").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    encryptedAccessToken: text("encrypted_access_token"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("user_calendar_connections_user_key").on(t.userId),
    check("user_calendar_connections_provider_check", sql`${t.provider} in ('google', 'microsoft')`),
  ],
);

/**
 * A person's own account connected through Composio's managed apps: Zoom (video meetings), or
 * Google Calendar (`google_calendar`: busy times, booking events and Meet links while ASR's own
 * Google OAuth app waits for verification; a direct `user_calendar_connections` row wins when both
 * exist). `externalAccountId` is Composio's connected account; `externalUserId` the id we gave
 * Composio for this person. No tokens are stored here (Composio keeps them).
 */
export const userMeetingConnections = pgTable(
  "user_meeting_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    externalUserId: text("external_user_id").notNull(),
    status: text("status").notNull().default("pending"),
    /** The connected account's address, when known (Google Calendar: its primary calendar). */
    accountEmail: text("account_email"),
    lastError: text("last_error"),
    ...timestamps,
  },
  (t) => [
    unique("user_meeting_connections_user_provider_key").on(t.userId, t.provider),
    check("user_meeting_connections_provider_check", sql`${t.provider} in ('zoom', 'google_calendar')`),
    check("user_meeting_connections_status_check", sql`${t.status} in ('pending', 'active')`),
  ],
);

/**
 * A booking menu: one public page (`/book/menu/<id>`) that lists several of the account's calendars, each opening its
 * own booking page (GoHighLevel's calendar groups / service menu; docs/CALENDARS.md "Booking menus"). `calendarIds`
 * is the order shown; ids that are no longer the account's active calendars are skipped by
 * app.get_public_booking_menu().
 */
export const bookingMenus = pgTable(
  "booking_menus",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    description: text("description"),
    calendarIds: uuid("calendar_ids").array().notNull().default(sql`'{}'::uuid[]`),
    status: text("status").notNull().default("active"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "booking_menus_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("booking_menus_name_check", sql`char_length(btrim(${t.name})) between 1 and 120`),
    check("booking_menus_description_check", sql`${t.description} is null or char_length(${t.description}) <= 2000`),
    check("booking_menus_calendars_check", sql`cardinality(${t.calendarIds}) <= 20`),
    check("booking_menus_status_check", sql`${t.status} in ('active', 'inactive')`),
    index("booking_menus_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * Blocked-off time (GoHighLevel's "Block off time"; docs/CALENDARS.md "Blocking off time"): either one calendar
 * (`calendarId`) or one team member (`userId`, on every calendar of this client account they host or are on) is busy
 * from `startsAt` to `endsAt`. Booking pages leave it out like busy times in a connected calendar
 * (app.calendar_time_blocks()); the team can still book over it.
 */
export const calendarBlocks = pgTable(
  "calendar_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    calendarId: uuid("calendar_id"),
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "cascade" }),
    title: text("title"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "calendar_blocks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "calendar_blocks_calendar_fk", columns: [t.calendarId, t.subAccountId], foreignColumns: [calendars.id, calendars.subAccountId] }).onDelete("cascade"),
    check("calendar_blocks_target_check", sql`(${t.calendarId} is null) <> (${t.userId} is null)`),
    check("calendar_blocks_time_check", sql`${t.endsAt} > ${t.startsAt} and ${t.endsAt} - ${t.startsAt} <= interval '31 days'`),
    check("calendar_blocks_title_check", sql`${t.title} is null or char_length(${t.title}) <= 120`),
    index("calendar_blocks_sub_account_idx").on(t.subAccountId, t.startsAt),
    index("calendar_blocks_calendar_idx").on(t.calendarId, t.startsAt),
    index("calendar_blocks_user_idx").on(t.userId, t.startsAt),
  ],
);
