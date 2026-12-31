/**
 * Communication Hub Phase B (docs/COMM-HUB.md "Tickets" and "Meetings"): turning a client chat message into a ticket,
 * scheduling a meeting with guests in a chat, and the cards both show under their messages. Everything runs as the
 * signed-in person (RLS, and the app.comm_* functions check them); only the meeting's calendar invite runs with the
 * service role, after the person's own app.comm_create_meeting went through.
 */
import { projectPhases, projects, type UserTx } from "@asr/db";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { zonedTimeToUtc } from "./availability";
import { createGuestEvent, type GuestEventResult } from "./calendar-sync";
import { canonicalZone, COMM_TICKET_PRIORITIES, COMM_TICKET_STATUSES, type CommCards, type CommMeetingCard, type CommTicketCard } from "./comm-cards-client";
import { hasPgCode, UserFacingError } from "./errors";
import { applyBoardOp } from "./projects";

export * from "./comm-cards-client";

/** The database's own checks (42501 not allowed, 22023 bad input) as messages people see. */
function friendly(error: unknown): never {
  if (hasPgCode(error, "42501") || hasPgCode(error, "22023")) {
    const e = error as { message?: string; cause?: { message?: string } };
    const raw = String(e.cause?.message ?? e.message ?? "").replace(/^.*?:\s*/, "").trim();
    const text = hasPgCode(error, "42501") && (!raw || raw === "not allowed") ? "You can't do that here." : raw || "That didn't work.";
    throw new UserFacingError(text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : "."));
  }
  throw error;
}
async function call<T>(tx: UserTx, query: ReturnType<typeof sql>): Promise<T> {
  try {
    const rows = await tx.execute<{ v: T }>(query);
    return rows[0]!.v;
  } catch (error) {
    friendly(error);
  }
}

// ── Tickets ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The project phase tickets go into (made at the end of the board the first time). */
export const TICKETS_PHASE = "Tickets";

export const commTicketInput = z.object({
  messageId: z.uuid(),
  title: z.string().trim().min(1, "Give the ticket a title.").max(200, "Titles can be up to 200 characters."),
  priority: z.enum(COMM_TICKET_PRIORITIES),
  projectId: z.uuid().nullish(),
  assigneeId: z.uuid().nullish(),
  showToClient: z.boolean().default(true),
  includeContext: z.boolean().default(true),
});
export type CommTicketInput = z.input<typeof commTicketInput>;

/**
 * Turns a client chat message into a ticket (the agency's team). With a project: a team task in its "Tickets" phase,
 * added as the person (RLS: the Projects module, team side) and assigned (the assignee's My board card comes with it);
 * app.comm_create_ticket then numbers it, names the task "#TK-<n> <title>" and fills the card's notes. Without one: a
 * card straight on the assignee's board. Returns the ticket's id.
 */
export async function createCommTicket(tx: UserTx, raw: CommTicketInput): Promise<string> {
  const input = commTicketInput.parse(raw);
  const [msg] = await tx.execute<{ agency_id: string; sub_account_id: string | null; kind: string }>(sql`
    select m.agency_id, m.sub_account_id, c.kind from comm_messages m join comm_conversations c on c.id = m.conversation_id where m.id = ${input.messageId}::uuid`);
  if (!msg) throw new UserFacingError("That message isn't there any more.");
  if (msg.kind !== "client" || !msg.sub_account_id) throw new UserFacingError("Tickets are for client chats.");
  let taskId: string | null = null;
  if (input.projectId) {
    const scope = { agencyId: msg.agency_id, subAccountId: msg.sub_account_id };
    const [project] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, input.projectId), eq(projects.subAccountId, msg.sub_account_id), ne(projects.status, "archived")));
    if (!project) throw new UserFacingError("Pick one of this client's projects.");
    const [phase] = await tx
      .select({ id: projectPhases.id })
      .from(projectPhases)
      .where(and(eq(projectPhases.projectId, project.id), eq(projectPhases.name, TICKETS_PHASE)))
      .orderBy(asc(projectPhases.position))
      .limit(1);
    const phaseId = phase?.id ?? (await applyBoardOp(tx, scope, project.id, { op: "addPhase", name: TICKETS_PHASE }));
    taskId = await applyBoardOp(tx, scope, project.id, { op: "addTask", phaseId, name: input.title, owner: "team" });
    if (input.assigneeId) await applyBoardOp(tx, scope, project.id, { op: "assignTask", id: taskId, assigneeId: input.assigneeId });
  }
  return call<string>(
    tx,
    sql`select app.comm_create_ticket(${input.messageId}::uuid, ${input.title}, ${input.priority}, ${taskId}::uuid, ${input.assigneeId ?? null}::uuid,
      ${input.showToClient}, ${input.includeContext}) as v`,
  );
}

/** The team changes a ticket's status; its card (or project task) moves too. */
export async function setCommTicketStatus(tx: UserTx, ticketId: string, status: string): Promise<void> {
  const s = z.enum(COMM_TICKET_STATUSES).parse(status);
  await call(tx, sql`select app.comm_set_ticket_status(${ticketId}::uuid, ${s}) as v`);
}

type TicketRow = {
  id: string;
  number: number;
  title: string;
  priority: CommTicketCard["priority"];
  status: CommTicketCard["status"];
  message_id: string | null;
  topic_id: string | null;
  parent_id: string | null;
  project_id: string | null;
  project_name: string | null;
  assignee_id: string | null;
  show_to_client: boolean;
  created_at: string | Date;
};
const ticketColumns = sql`k.id, k.number, k.title, k.priority, k.status, k.message_id, m.topic_id, m.parent_id, k.project_id,
  (select p.name from projects p where p.id = k.project_id) as project_name, k.assignee_id, k.show_to_client, k.created_at`;
const toTicket = (r: TicketRow): CommTicketCard => ({
  id: r.id,
  number: r.number,
  title: r.title,
  priority: r.priority,
  status: r.status,
  messageId: r.message_id,
  topicId: r.topic_id,
  parentId: r.parent_id,
  projectId: r.project_id,
  projectName: r.project_name,
  assigneeId: r.assignee_id,
  showToClient: r.show_to_client,
  createdAt: new Date(r.created_at).toISOString(),
});

/** A client account's tickets, newest first (the Client Hub's Tickets tab). */
export async function listClientTickets(tx: UserTx, subAccountId: string): Promise<CommTicketCard[]> {
  const rows = await tx.execute<TicketRow>(sql`
    select ${ticketColumns} from comm_tickets k left join comm_messages m on m.id = k.message_id
    where k.sub_account_id = ${subAccountId}::uuid order by k.number desc limit 500`);
  return [...rows].map(toTicket);
}

/** The client's projects a ticket can go on (not archived), newest first. */
export async function commTicketProjects(tx: UserTx, subAccountId: string): Promise<{ id: string; name: string }[]> {
  return tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.subAccountId, subAccountId), ne(projects.status, "archived")))
    .orderBy(sql`${projects.createdAt} desc`);
}

// ── Meetings ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const commMeetingInput = z.object({
  topicId: z.uuid(),
  title: z.string().trim().min(1, "Give the meeting a title.").max(200, "Titles can be up to 200 characters."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Pick a start time."),
  minutes: z.coerce.number().int().min(5, "Meetings are at least 5 minutes.").max(720, "Meetings are up to 12 hours."),
  timeZone: z.string().min(1).max(64).default("Asia/Kolkata"),
  agencyGuests: z.array(z.uuid()).max(50).default([]),
  clientGuests: z.array(z.uuid()).max(50).default([]),
  wantMeet: z.boolean().default(true),
  /** The notetaker joins and records it. Left out: yes when the client is invited. Only where the agency has it (docs/NOTETAKER.md). */
  notetaker: z.boolean().optional(),
  notes: z.string().max(2000, "Notes can be up to 2000 characters.").default(""),
});
export type CommMeetingInput = z.input<typeof commMeetingInput>;

/** Schedules a meeting in a topic (the agency's team) and posts it there. Returns its id; the invite is sent next. */
export async function createCommMeeting(tx: UserTx, raw: CommMeetingInput): Promise<string> {
  const parsed = commMeetingInput.parse(raw);
  const v = { ...parsed, timeZone: canonicalZone(parsed.timeZone) };
  let startsAt: Date;
  try {
    startsAt = zonedTimeToUtc(v.date, v.time, v.timeZone);
  } catch {
    throw new UserFacingError("Pick a valid date, time and time zone.");
  }
  if (Number.isNaN(startsAt.getTime())) throw new UserFacingError("Pick a valid date and time.");
  const list = (ids: string[]) => `{${ids.join(",")}}`;
  const id = await call<string>(
    tx,
    sql`select app.comm_create_meeting(${v.topicId}::uuid, ${v.title}, ${startsAt.toISOString()}::timestamptz, ${v.minutes}, ${list(v.agencyGuests)}::uuid[],
      ${list(v.clientGuests)}::uuid[], ${v.wantMeet}, ${v.notes}, ${v.timeZone}) as v`,
  );
  // Its recording is planned once the invite has made the Google Meet link.
  if (v.wantMeet && v.notetaker !== false) await call(tx, sql`select app.comm_meeting_notetaker(${id}::uuid, ${v.notetaker ?? null}::boolean, false) as v`);
  return id;
}

type InviteRow = { id: string; organizer_id: string | null; title: string; notes: string; starts_at: string | Date; ends_at: string | Date; time_zone: string; want_meet: boolean; chat_name: string; guests: { email: string; name: string }[] };

/**
 * Sends a new meeting's invites from the organiser's own connected calendar (service role, right after their own
 * app.comm_create_meeting): Google emails every guest and makes the Meet link. Without a connected calendar the
 * meeting is marked "no_calendar" and its card offers the .ics file and Add to calendar. Never throws.
 */
export async function sendCommMeetingInvite(tx: UserTx, meetingId: string, f: typeof fetch = fetch): Promise<GuestEventResult["status"] | "skipped"> {
  const [m] = await tx.execute<InviteRow>(sql`select * from app.comm_meeting_invite(${meetingId}::uuid)`);
  if (!m) return "skipped";
  const result: GuestEventResult = m.organizer_id
    ? await createGuestEvent(
        tx,
        m.organizer_id,
        {
          title: m.title,
          description: [m.notes, `Scheduled in the ${m.chat_name} chat.`].filter(Boolean).join("\n\n"),
          start: new Date(m.starts_at),
          end: new Date(m.ends_at),
          timeZone: m.time_zone,
          attendees: m.guests,
          meet: m.want_meet,
          requestId: m.id,
        },
        f,
      )
    : { status: "no_calendar" };
  await tx.execute(sql`select app.comm_meeting_invite_result(${meetingId}::uuid, ${result.status},
    ${result.status === "sent" ? result.eventId : null}, ${result.status === "sent" ? result.meetUrl : null},
    ${result.status === "sent" ? result.link : null}, ${result.status === "failed" ? result.error : null})`);
  return result.status;
}

/** When sending the invites broke before its result was saved: the card says they couldn't be sent, not "Sending invites…" for ever. */
export async function markCommMeetingInviteFailed(tx: UserTx, meetingId: string, error: unknown): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300) || "Couldn't send the invites.";
  await tx.execute(sql`select app.comm_meeting_invite_result(${meetingId}::uuid, 'failed', null, null, null, ${message})`);
}

type MeetingRow = {
  id: string;
  message_id: string | null;
  title: string;
  notes: string;
  starts_at: string | Date;
  ends_at: string | Date;
  time_zone: string;
  agency_guest_ids: string[];
  client_guest_ids: string[];
  want_meet: boolean;
  meet_url: string | null;
  calendar_link: string | null;
  invite_status: CommMeetingCard["inviteStatus"];
  created_by: string | null;
};
const toMeeting = (r: MeetingRow): CommMeetingCard => ({
  id: r.id,
  messageId: r.message_id,
  title: r.title,
  notes: r.notes,
  startsAt: new Date(r.starts_at).toISOString(),
  endsAt: new Date(r.ends_at).toISOString(),
  timeZone: r.time_zone,
  agencyGuestIds: [...r.agency_guest_ids],
  clientGuestIds: [...r.client_guest_ids],
  wantMeet: r.want_meet,
  meetUrl: r.meet_url,
  calendarLink: r.calendar_link,
  inviteStatus: r.invite_status,
  createdBy: r.created_by,
});
const meetingColumns = sql`x.id, x.message_id, x.title, x.notes, x.starts_at, x.ends_at, x.time_zone, x.agency_guest_ids, x.client_guest_ids, x.want_meet,
  x.meet_url, x.calendar_link, x.invite_status, x.created_by`;

/** One meeting, as the signed-in person reads it (RLS: people in its chat). */
export async function getCommMeeting(tx: UserTx, meetingId: string): Promise<CommMeetingCard | null> {
  const [r] = await tx.execute<MeetingRow>(sql`select ${meetingColumns} from comm_meetings x where x.id = ${meetingId}::uuid`);
  return r ? toMeeting(r) : null;
}

// ── The cards under messages ─────────────────────────────────────────────────────────────────────────────────────

/** One ticket's card, read as the person (RLS): the chat shows it straight after "Create Ticket" without reloading the feed. */
export async function getCommTicketCard(tx: UserTx, ticketId: string): Promise<CommTicketCard | null> {
  const [row] = await tx.execute<TicketRow>(sql`
    select ${ticketColumns} from comm_tickets k left join comm_messages m on m.id = k.message_id where k.id = ${ticketId}::uuid`);
  return row ? toTicket(row) : null;
}

/** One meeting's card, read as the person (RLS), for the chat right after "Send Invites & Post in Chat". */
export async function getCommMeetingCard(tx: UserTx, meetingId: string): Promise<CommMeetingCard | null> {
  const [row] = await tx.execute<MeetingRow>(sql`select ${meetingColumns} from comm_meetings x where x.id = ${meetingId}::uuid`);
  return row ? toMeeting(row) : null;
}
/**
 * A chat's tickets and meetings for the cards under their messages (RLS: a client sees only tickets posted on the
 * message). `clientView` shows the agency's team the client's view (the client's Team Chat page).
 */
export async function listCommCards(tx: UserTx, conversationId: string, opts: { clientView?: boolean } = {}): Promise<CommCards> {
  const tickets = await tx.execute<TicketRow>(sql`
    select ${ticketColumns} from comm_tickets k left join comm_messages m on m.id = k.message_id
    where k.conversation_id = ${conversationId}::uuid and k.message_id is not null ${opts.clientView ? sql`and k.show_to_client` : sql``}
    order by k.number desc limit 500`);
  const meetings = await tx.execute<MeetingRow>(sql`
    select ${meetingColumns} from comm_meetings x where x.conversation_id = ${conversationId}::uuid and x.message_id is not null
    order by x.starts_at desc limit 500`);
  return { tickets: [...tickets].map(toTicket), meetings: [...meetings].map(toMeeting) };
}
