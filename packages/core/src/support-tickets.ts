import { agencyAiKeys, agencySupportSettings, subAccounts, supportClientChatOff, supportMessages, supportNotifications, supportThreads, type UserTx } from "@asr/db";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import { verifyAuthHook } from "./auth-emails";
import { stripQuotedReply } from "./imap-inbox";
import { sendPlatformEmail, type PlatformEmail } from "./platform-email";

/**
 * Support tickets (docs/SUPPORT.md): an agency's team writes to ASR's support staff (desk "asr"), who answer from the
 * super admin panel (Support inbox) or by email; a client account's own people write to their agency (desk "agency"),
 * whose team answers from the agency's Tickets inbox or from its support email. Customers can answer by email
 * too. Threads and messages are read through row-level security and written only through the app.support_* functions,
 * which do the checks. ASR's staff never see an agency's desk.
 */
export type SupportDesk = "asr" | "agency";
export type SupportStatus = "bot" | "open" | "pending" | "solved";
export type SupportPriority = "normal" | "high";
export const SUPPORT_STATUSES: readonly SupportStatus[] = ["open", "pending", "solved"];
export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = { bot: "With the assistant", open: "Open", pending: "Waiting on customer", solved: "Solved" };
/** What customers see: "pending" means support answered and it's their turn. */
export const SUPPORT_CUSTOMER_STATUS_LABELS: Record<SupportStatus, string> = { bot: "With the assistant", open: "Waiting on support", pending: "Support replied", solved: "Solved" };

export type SupportThread = {
  id: string;
  number: number;
  agencyId: string;
  subAccountId: string | null;
  requesterId: string | null;
  kind: "chat" | "ticket";
  /** Who answers: ASR's support staff, or the agency's own team. */
  desk: SupportDesk;
  status: SupportStatus;
  priority: SupportPriority;
  subject: string;
  channel: string;
  assignedTo: string | null;
  lastCustomerAt: Date | null;
  lastStaffAt: Date | null;
  customerReadAt: Date | null;
  staffReadAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  requesterName: string | null;
  requesterEmail: string | null;
  agencyName: string | null;
  subAccountName: string | null;
  /** On the agency's desk: the client manages the account itself, so tickets are its only way to write to the agency. */
  selfManaged: boolean;
  assignedName: string | null;
};
export type SupportMessage = {
  id: string;
  authorKind: "customer" | "staff" | "ai" | "system";
  authorId: string | null;
  body: string;
  internal: boolean;
  via: string;
  /** Help articles the assistant used (its answers only). */
  articleSlugs: string[];
  createdAt: Date;
};
export type SupportStaffMember = { userId: string; name: string; email: string; role: "owner" | "admin" | "support" };

export const SUPPORT_BODY_MAX = 20_000;

function rethrow(error: unknown, denied = "You can't do that on this ticket."): never {
  if (isPermissionDenied(error)) throw new UserFacingError(denied);
  if (hasPgCode(error, "P0002")) throw new UserFacingError("That ticket doesn't exist.");
  if (hasPgCode(error, "22023")) {
    const e = error as { message?: string; cause?: { message?: string } };
    const message = e.cause?.message ?? e.message ?? "";
    throw new UserFacingError(/^bad /.test(message) ? "That option isn't allowed." : message);
  }
  throw error;
}

async function call<T>(run: () => Promise<T>, denied?: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    rethrow(error, denied);
  }
}

const cleanBody = (body: string) => body.replace(/\r\n/g, "\n").trim().slice(0, SUPPORT_BODY_MAX);

// ── Customers ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Can the signed-in person raise a ticket for this agency (subAccountId null) or client account? */
export async function supportCanOpen(tx: UserTx, agencyId: string, subAccountId: string | null): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.support_can_open(${agencyId}::uuid, ${subAccountId}::uuid) as ok`);
  return rows[0]?.ok === true;
}

export type OpenTicketInput = { agencyId: string; subAccountId: string | null; subject: string; body: string; priority?: SupportPriority; channel?: "app" | "mcp" };

export async function openSupportTicket(tx: UserTx, input: OpenTicketInput): Promise<{ id: string; number: number }> {
  const rows = await call(
    () =>
      tx.execute<{ id: string }>(sql`
        select app.support_open_ticket(${input.agencyId}::uuid, ${input.subAccountId}::uuid, ${input.subject.replace(/\s+/g, " ").trim()},
          ${cleanBody(input.body)}, ${input.priority ?? "normal"}, ${input.channel ?? "app"}) as id`),
    "You can't raise tickets here.",
  );
  const id = rows[0]!.id;
  // A separate statement: the new row isn't visible to the statement that made it.
  const [t] = await tx.select({ number: supportThreads.number }).from(supportThreads).where(eq(supportThreads.id, id));
  return { id, number: Number(t?.number ?? 0) };
}

export async function replyAsCustomer(tx: UserTx, threadId: string, body: string, via: "app" | "mcp" | "chat" = "app"): Promise<string> {
  const rows = await call(() => tx.execute<{ id: string }>(sql`select app.support_customer_reply(${threadId}::uuid, ${cleanBody(body)}, ${via}) as id`));
  return rows[0]!.id;
}

export async function solveAsCustomer(tx: UserTx, threadId: string): Promise<void> {
  await call(() => tx.execute(sql`select app.support_customer_solve(${threadId}::uuid)`));
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type ClientManagement = "managed" | "self";
/** Threads of self-managed client accounts (or not); the same rule as `agencyChatOff`. Accounts are read as the person (RLS). */
const SELF_MANAGED = sql`(select s.id from public.sub_accounts s where s.kind = 'client' and s.management = 'self')`;
const managedBy = (m: ClientManagement) =>
  m === "self" ? sql`sub_account_id in ${SELF_MANAGED}` : sql`(sub_account_id is null or sub_account_id not in ${SELF_MANAGED})`;

export type ListThreadsOptions = {
  /** Only this agency's threads (its own and its client accounts'), or only one client account's. */
  agencyId?: string;
  subAccountId?: string;
  /** Agency-level threads only (not its client accounts'). */
  agencyOnly?: boolean;
  desk?: SupportDesk;
  /** The agency's desk: only tickets of client accounts the client manages itself ("self"), or of the others ("managed"). */
  management?: ClientManagement;
  status?: SupportStatus | "active";
  /** Staff: "me", "none" (unassigned) or a staff member's id. */
  assigned?: string;
  /** "ticket": tickets only. "customer": what a customer's ticket list shows, tickets and chats handed to a person. */
  kind?: "chat" | "ticket" | "customer";
  query?: string;
  limit?: number;
  offset?: number;
};

async function withPeople(tx: UserTx, rows: (typeof supportThreads.$inferSelect)[]): Promise<SupportThread[]> {
  if (!rows.length) return [];
  const people = await tx.execute<{ thread_id: string; requester_name: string | null; requester_email: string | null; agency_name: string | null; sub_account_name: string | null; assigned_name: string | null }>(
    sql`select * from app.support_thread_people(${sql`array[${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)}]`})`,
  );
  const byId = new Map(people.map((p) => [p.thread_id, p]));
  const subs = [...new Set(rows.flatMap((r) => (r.desk === "agency" && r.subAccountId ? [r.subAccountId] : [])))];
  const own = subs.length
    ? await tx.select({ id: subAccounts.id }).from(subAccounts).where(and(inArray(subAccounts.id, subs), eq(subAccounts.kind, "client"), eq(subAccounts.management, "self")))
    : [];
  const selfManaged = new Set(own.map((s) => s.id));
  return rows.map((r) => {
    const p = byId.get(r.id);
    return {
      id: r.id,
      number: Number(r.number),
      agencyId: r.agencyId,
      subAccountId: r.subAccountId,
      requesterId: r.requesterId,
      kind: r.kind as SupportThread["kind"],
      desk: r.desk as SupportDesk,
      status: r.status as SupportStatus,
      priority: r.priority as SupportPriority,
      subject: r.subject,
      channel: r.channel,
      assignedTo: r.assignedTo,
      lastCustomerAt: r.lastCustomerAt,
      lastStaffAt: r.lastStaffAt,
      customerReadAt: r.customerReadAt,
      staffReadAt: r.staffReadAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      requesterName: p?.requester_name ?? null,
      requesterEmail: p?.requester_email ?? null,
      agencyName: p?.agency_name ?? null,
      subAccountName: p?.sub_account_name ?? null,
      selfManaged: r.desk === "agency" && !!r.subAccountId && selfManaged.has(r.subAccountId),
      assignedName: p?.assigned_name ?? null,
    };
  });
}

/** Threads the signed-in person can see (row-level security), newest activity first. */
export async function listSupportThreads(tx: UserTx, userId: string, o: ListThreadsOptions = {}): Promise<SupportThread[]> {
  const where: SQL[] = [];
  if (o.agencyId) where.push(eq(supportThreads.agencyId, o.agencyId));
  if (o.subAccountId) where.push(eq(supportThreads.subAccountId, o.subAccountId));
  if (o.agencyOnly) where.push(isNull(supportThreads.subAccountId));
  if (o.desk) where.push(eq(supportThreads.desk, o.desk));
  if (o.management) where.push(managedBy(o.management));
  if (o.kind === "customer") where.push(or(eq(supportThreads.kind, "ticket"), ne(supportThreads.status, "bot"))!);
  else if (o.kind) where.push(eq(supportThreads.kind, o.kind));
  if (o.status === "active") where.push(inArray(supportThreads.status, ["open", "pending"]));
  else if (o.status) where.push(eq(supportThreads.status, o.status));
  if (o.assigned === "me") where.push(eq(supportThreads.assignedTo, userId));
  else if (o.assigned === "none") where.push(isNull(supportThreads.assignedTo));
  else if (o.assigned && /^[0-9a-f-]{36}$/i.test(o.assigned)) where.push(eq(supportThreads.assignedTo, o.assigned));
  const q = (o.query ?? "").trim().slice(0, 200);
  if (q) {
    const n = /^#?(\d{1,12})$/.exec(q);
    where.push(n ? eq(supportThreads.number, Number(n[1])) : or(ilike(supportThreads.subject, `%${q.replace(/[%_\\]/g, "\\$&")}%`))!);
  }
  const rows = await tx
    .select()
    .from(supportThreads)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(supportThreads.updatedAt))
    .limit(Math.max(1, Math.min(o.limit ?? 50, 200)))
    .offset(Math.max(0, o.offset ?? 0));
  return withPeople(tx, rows);
}

/** A thread and its messages, or null when it doesn't exist or isn't theirs. Staff notes come only to staff (RLS). */
export async function getSupportThread(tx: UserTx, threadId: string): Promise<{ thread: SupportThread; messages: SupportMessage[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) return null;
  const rows = await tx.select().from(supportThreads).where(eq(supportThreads.id, threadId));
  if (!rows.length) return null;
  const [thread] = await withPeople(tx, rows);
  const messages = await tx
    .select({
      id: supportMessages.id,
      authorKind: supportMessages.authorKind,
      authorId: supportMessages.authorId,
      body: supportMessages.body,
      internal: supportMessages.internal,
      via: supportMessages.via,
      articleSlugs: supportMessages.articleSlugs,
      createdAt: supportMessages.createdAt,
    })
    .from(supportMessages)
    .where(eq(supportMessages.threadId, threadId))
    .orderBy(asc(supportMessages.createdAt), asc(supportMessages.id));
  return { thread: thread!, messages: messages as SupportMessage[] };
}

/** Find a thread by its number ("#1042") or id. */
export async function findSupportThreadId(tx: UserTx, ref: string): Promise<string | null> {
  const n = /^#?(\d{1,12})$/.exec(ref.trim());
  if (!n) return /^[0-9a-f-]{36}$/i.test(ref.trim()) ? ref.trim() : null;
  const rows = await tx.select({ id: supportThreads.id }).from(supportThreads).where(eq(supportThreads.number, Number(n[1])));
  return rows[0]?.id ?? null;
}

/**
 * Where the signed-in person reads a ticket: ASR's support inbox for staff (ASR's desk), the agency's Tickets
 * inbox for its team (the agency's desk), else the client account's or agency's Help.
 */
export async function supportThreadPath(tx: UserTx, threadId: string): Promise<string | null> {
  const found = await getSupportThread(tx, threadId);
  if (!found) return null;
  const { thread } = found;
  if (thread.desk === "asr") {
    const staff = await tx.execute<{ ok: boolean }>(sql`select app.is_support_staff() as ok`);
    if (staff[0]?.ok) return `/admin/support/${threadId}`;
  } else if (await isAgencyDesk(tx, thread.agencyId)) {
    return `/agency/${thread.agencyId}/help/clients/${threadId}`;
  }
  if (thread.subAccountId) {
    const [row] = await tx.execute<{ ok: boolean }>(sql`select app.can_access_sub_account(${thread.subAccountId}::uuid) as ok`);
    if (row?.ok) return `/s/${thread.subAccountId}/help/tickets/${threadId}`;
  }
  return `/agency/${thread.agencyId}/help/tickets/${threadId}`;
}

export async function markSupportRead(tx: UserTx, threadId: string): Promise<void> {
  await tx.execute(sql`select app.support_mark_read(${threadId}::uuid)`);
}

/** Customer side: threads with a staff reply they haven't opened yet. */
export function customerUnread(t: Pick<SupportThread, "lastStaffAt" | "customerReadAt">): boolean {
  return !!t.lastStaffAt && (!t.customerReadAt || t.customerReadAt < t.lastStaffAt);
}
/** Staff side: threads with a customer message nobody on staff has opened since. */
export function staffUnread(t: Pick<SupportThread, "lastCustomerAt" | "staffReadAt">): boolean {
  return !!t.lastCustomerAt && (!t.staffReadAt || t.staffReadAt < t.lastCustomerAt);
}

// ── Staff ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function replyAsStaff(
  tx: UserTx,
  threadId: string,
  body: string,
  o: { internal?: boolean; status?: Exclude<SupportStatus, "bot">; via?: "app" | "mcp" } = {},
): Promise<string> {
  const rows = await call(
    () => tx.execute<{ id: string }>(sql`select app.support_staff_reply(${threadId}::uuid, ${cleanBody(body)}, ${o.internal ?? false}, ${o.status ?? null}, ${o.via ?? "app"}) as id`),
    "Only support staff can answer tickets.",
  );
  return rows[0]!.id;
}

/** Status, priority and assignment; `assignTo: null` unassigns, leaving it out keeps who it's assigned to. */
export async function updateSupportThread(
  tx: UserTx,
  threadId: string,
  o: { status?: Exclude<SupportStatus, "bot">; priority?: SupportPriority; assignTo?: string | null },
): Promise<void> {
  const assign = o.assignTo !== undefined;
  await call(
    () => tx.execute(sql`select app.support_update_thread(${threadId}::uuid, ${o.status ?? null}, ${o.priority ?? null}, ${assign}, ${assign ? o.assignTo : null}::uuid)`),
    "Only support staff can change tickets.",
  );
}

export async function listSupportStaff(tx: UserTx): Promise<SupportStaffMember[]> {
  const rows = await call(() => tx.execute<{ user_id: string; name: string | null; email: string | null; role: SupportStaffMember["role"] }>(sql`select * from app.support_staff_list()`), "Only support staff can see the team.");
  return rows.map((r) => ({ userId: r.user_id, name: r.name ?? r.email ?? "", email: r.email ?? "", role: r.role }));
}

/** Platform owner only: add someone (by the email they signed in with) as support staff or an admin. */
export async function setSupportStaff(tx: UserTx, email: string, role: "admin" | "support"): Promise<string> {
  const rows = await call(() => tx.execute<{ id: string }>(sql`select app.platform_set_staff(${email.trim()}, ${role}) as id`), "Only the platform owner can change the support team.");
  return rows[0]!.id;
}

export async function removeSupportStaff(tx: UserTx, userId: string): Promise<void> {
  await call(() => tx.execute(sql`select app.platform_remove_staff(${userId}::uuid)`), "Only the platform owner can change the support team.");
}

export type SupportNotification = { id: string; threadId: string; kind: string; createdAt: Date; number: number; subject: string };

/** The signed-in staff member's unread notices, newest first. */
export async function listSupportNotifications(tx: UserTx, userId: string, limit = 30): Promise<SupportNotification[]> {
  const rows = await tx
    .select({ id: supportNotifications.id, threadId: supportNotifications.threadId, kind: supportNotifications.kind, createdAt: supportNotifications.createdAt, number: supportThreads.number, subject: supportThreads.subject })
    .from(supportNotifications)
    .innerJoin(supportThreads, eq(supportThreads.id, supportNotifications.threadId))
    .where(and(eq(supportNotifications.staffId, userId), isNull(supportNotifications.readAt)))
    .orderBy(desc(supportNotifications.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, number: Number(r.number) }));
}

export async function markSupportNotificationsRead(tx: UserTx): Promise<void> {
  await tx.execute(sql`select app.support_mark_notifications_read()`);
}

/** Inbox counts for the filters: ASR's desk (staff), or one agency's desk (agencyId), all of it or by who manages the client. */
export async function supportInboxCounts(tx: UserTx, userId: string, agencyId?: string, management?: ClientManagement): Promise<{ open: number; pending: number; mine: number; unassigned: number }> {
  const desk = agencyId ? sql`desk = 'agency' and agency_id = ${agencyId}::uuid` : sql`desk = 'asr'`;
  const scope = management ? sql`${desk} and ${managedBy(management)}` : desk;
  const rows = await tx.execute<{ open: number; pending: number; mine: number; unassigned: number }>(sql`
    select count(*) filter (where status = 'open')::int as open,
           count(*) filter (where status = 'pending')::int as pending,
           count(*) filter (where status in ('open', 'pending') and assigned_to = ${userId}::uuid)::int as mine,
           count(*) filter (where status = 'open' and assigned_to is null)::int as unassigned
    from public.support_threads where ${scope}`);
  return rows[0] ?? { open: 0, pending: 0, mine: 0, unassigned: 0 };
}

// ── The agency's desk (its client accounts' tickets) ─────────────────────────────────────────────────────────────

/** Does the signed-in person answer this agency's desk (an agency-level member)? */
export async function isAgencyDesk(tx: UserTx, agencyId: string): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.support_agency_desk(${agencyId}::uuid) as ok`);
  return rows[0]?.ok === true;
}

/** Can the signed-in person use the help chat here (agency people always; a client account's when its agency allows)? */
export async function supportCanChat(tx: UserTx, agencyId: string, subAccountId: string | null): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.support_can_chat(${agencyId}::uuid, ${subAccountId}::uuid) as ok`);
  return rows[0]?.ok === true;
}

/** The agency team's answer on its desk: emailed to the client unless it's a note. */
export async function replyAsAgency(
  tx: UserTx,
  threadId: string,
  body: string,
  o: { internal?: boolean; status?: Exclude<SupportStatus, "bot">; via?: "app" | "mcp" } = {},
): Promise<string> {
  const rows = await call(
    () => tx.execute<{ id: string }>(sql`select app.support_agency_reply(${threadId}::uuid, ${cleanBody(body)}, ${o.internal ?? false}, ${o.status ?? null}, ${o.via ?? "app"}) as id`),
    "Only your agency's team can answer client tickets.",
  );
  return rows[0]!.id;
}

/** Status, priority and assignment on the agency's desk; `assignTo: null` unassigns. */
export async function updateAgencyThread(
  tx: UserTx,
  threadId: string,
  o: { status?: Exclude<SupportStatus, "bot">; priority?: SupportPriority; assignTo?: string | null },
): Promise<void> {
  const assign = o.assignTo !== undefined;
  await call(
    () => tx.execute(sql`select app.support_agency_update(${threadId}::uuid, ${o.status ?? null}, ${o.priority ?? null}, ${assign}, ${assign ? o.assignTo : null}::uuid)`),
    "Only your agency's team can change client tickets.",
  );
}

/** The agency's team (agency-level people), for assigning its desk's tickets. */
export async function listAgencySupportTeam(tx: UserTx, agencyId: string): Promise<{ userId: string; name: string; email: string }[]> {
  const rows = await call(() => tx.execute<{ user_id: string; name: string | null; email: string | null }>(sql`select * from app.support_agency_team(${agencyId}::uuid)`));
  return rows.map((r) => ({ userId: r.user_id, name: r.name ?? r.email ?? "", email: r.email ?? "" }));
}

// ── Agency settings ──────────────────────────────────────────────────────────────────────────────────────────────

export type AgencySupportSettings = {
  /** "agency": client accounts raise tickets with the agency; "off": they can't raise tickets. */
  clientSupport: "agency" | "off";
  /** Where client tickets are emailed (null: the agency's owners). */
  supportEmail: string | null;
  /** Client accounts get the help chat, on the agency's own AI key. */
  clientChat: boolean;
};

export async function getAgencySupportSettings(tx: UserTx, agencyId: string): Promise<AgencySupportSettings> {
  const [row] = await tx.select().from(agencySupportSettings).where(eq(agencySupportSettings.agencyId, agencyId));
  return { clientSupport: row?.clientSupport === "off" ? "off" : "agency", supportEmail: row?.supportEmail ?? null, clientChat: row?.clientChat ?? false };
}

const EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;

export async function saveAgencySupportSettings(tx: UserTx, agencyId: string, input: AgencySupportSettings): Promise<void> {
  const supportEmail = input.supportEmail?.trim().toLowerCase() || null;
  if (supportEmail && (supportEmail.length > 254 || !EMAIL.test(supportEmail))) throw new UserFacingError("Enter a valid support email.");
  const clientChat = input.clientSupport !== "off" && input.clientChat;
  if (clientChat) {
    // The chat runs on the agency's own AI key (it pays, never ASR): one must be saved first.
    const keys = await tx.select({ provider: agencyAiKeys.provider }).from(agencyAiKeys).where(eq(agencyAiKeys.agencyId, agencyId));
    if (!keys.length) throw new UserFacingError("Add an AI key in AI settings first: the client chat runs on your own key.");
  }
  const values = { clientSupport: input.clientSupport, supportEmail, clientChat };
  await call(
    () => tx.insert(agencySupportSettings).values({ agencyId, ...values }).onConflictDoUpdate({ target: agencySupportSettings.agencyId, set: values }),
    "Only people who manage white-label settings can change this.",
  );
}

/** The agency's client accounts and whether each gets the client help chat (when the chat is on: all but those left out). */
export async function listClientChatAccounts(tx: UserTx, agencyId: string): Promise<{ id: string; name: string; chat: boolean }[]> {
  const [clients, off] = await Promise.all([
    tx
      .select({ id: subAccounts.id, name: subAccounts.name })
      .from(subAccounts)
      .where(and(eq(subAccounts.agencyId, agencyId), isNull(subAccounts.deletedAt)))
      .orderBy(asc(subAccounts.name)),
    tx.select({ id: supportClientChatOff.subAccountId }).from(supportClientChatOff).where(eq(supportClientChatOff.agencyId, agencyId)),
  ]);
  const left = new Set(off.map((o) => o.id));
  return clients.map((c) => ({ ...c, chat: !left.has(c.id) }));
}

/** Which client accounts get the client help chat: every one in `withChat`; the agency's other client accounts are left out. */
export async function setClientChatAccounts(tx: UserTx, agencyId: string, withChat: string[]): Promise<void> {
  const denied = "Only people who manage white-label settings can change this.";
  const [allowed] = await tx.execute<{ ok: boolean }>(sql`select app.can_agency(${agencyId}::uuid, 'white_label.manage') as ok`);
  if (!allowed?.ok) throw new UserFacingError(denied);
  const on = new Set(withChat);
  const accounts = await listClientChatAccounts(tx, agencyId);
  const turnOff = accounts.filter((a) => a.chat && !on.has(a.id)).map((a) => a.id);
  const turnOn = accounts.filter((a) => !a.chat && on.has(a.id)).map((a) => a.id);
  if (turnOn.length) {
    const removed = await call(
      () => tx.delete(supportClientChatOff).where(and(eq(supportClientChatOff.agencyId, agencyId), inArray(supportClientChatOff.subAccountId, turnOn))).returning({ id: supportClientChatOff.id }),
      denied,
    );
    // RLS hides the rows from people who can't change this, so nothing is deleted rather than an error.
    if (removed.length !== turnOn.length) throw new UserFacingError(denied);
  }
  if (turnOff.length) {
    await call(
      () =>
        tx
          .insert(supportClientChatOff)
          .values(turnOff.map((subAccountId) => ({ agencyId, subAccountId, createdBy: sql`(select auth.uid())` })))
          .onConflictDoNothing(),
      denied,
    );
  }
}

// ── Email ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Every customer-facing email carries a signed Reply-To (t<thread id>.<sig>@SUPPORT_EMAIL_DOMAIN). Replies arrive
// through Resend's inbound webhook (/api/support/inbound), are checked against the thread's requester or the support
// team, and are added to the thread with the quoted history cut off.

export const supportEmailDomain = () => (process.env.SUPPORT_EMAIL_DOMAIN ?? "").trim().toLowerCase() || null;

function supportKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("support-reply").digest();
}
const signThread = (body: string) => createHmac("sha256", supportKey()).update(body).digest("hex").slice(0, 16);
const toUuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

export function supportReplyAddress(threadId: string, domain = supportEmailDomain()): string | null {
  if (!domain || !/^[0-9a-f-]{36}$/i.test(threadId)) return null;
  const body = `t${threadId.replace(/-/g, "").toLowerCase()}`;
  return `${body}.${signThread(body)}@${domain}`;
}

/** The thread a reply address names, or null when it isn't ours or the signature doesn't match. */
export function parseSupportReplyAddress(address: string, domain = supportEmailDomain()): string | null {
  if (!domain) return null;
  const bare = /<([^<>]+)>/.exec(address)?.[1] ?? address;
  const m = /^t([0-9a-f]{32})\.([0-9a-f]{16})@(.+)$/.exec(bare.trim().toLowerCase());
  if (!m || m[3] !== domain) return null;
  const expected = Buffer.from(signThread(`t${m[1]}`));
  const given = Buffer.from(m[2]!);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return toUuid(m[1]!);
}

const appUrl = () => (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");

type CustomerEmailRow = {
  message_id: string;
  thread_id: string;
  number: number;
  subject: string;
  kind: "opened" | "reply";
  body: string;
  author_name: string;
  to_email: string;
  to_name: string;
  agency_name: string;
  sub_account_name: string | null;
  refs: string[];
  /** "agency": the agency answers (its name on the email, never ASR's). */
  desk?: SupportDesk;
  team_name?: string;
};

/** The email for one claimed message: a copy of a new ticket, or a reply (from ASR's staff or the agency's team). */
export function supportCustomerEmail(r: CustomerEmailRow, link: string | null): PlatformEmail & { headers: Record<string, string> } {
  const tag = `[Ticket #${r.number}]`;
  const team = r.team_name?.trim() || "ASR Support";
  const subject = r.kind === "opened" ? `${tag} We've got your request: ${r.subject}` : `Re: ${tag} ${r.subject}`;
  const who = r.desk === "agency" ? `someone from ${r.agency_name}` : "someone from the support team";
  const intro =
    r.kind === "opened"
      ? `Hi ${r.to_name},\n\nThanks for getting in touch. We've received your request and ${who} will reply soon. You can reply to this email to add anything.\n\nYour message:\n\n${r.body}`
      : `Hi ${r.to_name},\n\n${r.body}\n\n${r.author_name}\n${team}`;
  const view = link ? `\n\nSee the whole conversation: ${link}` : "";
  const replyTo = supportReplyAddress(r.thread_id);
  const headers: Record<string, string> = {};
  const last = r.refs.at(-1);
  if (last) {
    headers["In-Reply-To"] = last;
    headers.References = r.refs.slice(-10).join(" ");
  }
  return {
    to: r.to_email,
    subject,
    text: `${intro}${view}\n\n${replyTo ? "Reply to this email to answer." : ""}`.trim(),
    fromName: team,
    ...(replyTo ? { replyTo } : {}),
    headers,
  };
}

type StaffEmailRow = {
  notification_id: string;
  kind: string;
  thread_id: string;
  number: number;
  subject: string;
  to_email: string;
  to_name: string;
  requester_name: string | null;
  agency_name: string;
  sub_account_name: string | null;
  last_body: string | null;
};

const STAFF_EMAIL_INTRO: Record<string, string> = {
  new_ticket: "New ticket",
  handoff: "A chat needs a person",
  customer_reply: "The customer replied",
  assigned: "Assigned to you",
};

export function supportStaffEmail(r: StaffEmailRow): PlatformEmail {
  const where = [r.agency_name, r.sub_account_name].filter(Boolean).join(" › ");
  const link = appUrl() ? `${appUrl()}/admin/support/${r.thread_id}` : null;
  const replyTo = supportReplyAddress(r.thread_id);
  const quote = r.last_body ? `\n\n${r.last_body.slice(0, 2000)}` : "";
  return {
    to: r.to_email,
    subject: `${STAFF_EMAIL_INTRO[r.kind] ?? "Support"}: #${r.number} ${r.subject}`,
    text: `${STAFF_EMAIL_INTRO[r.kind] ?? "Support"} from ${r.requester_name ?? "a customer"} (${where}).${quote}${link ? `\n\nOpen it: ${link}` : ""}${replyTo ? "\n\nReplying to this email answers the customer." : ""}`,
    fromName: "ASR Support",
    ...(replyTo ? { replyTo } : {}),
  };
}

type AgencyEmailRow = {
  message_id: string;
  thread_id: string;
  number: number;
  subject: string;
  kind: "new" | "handoff" | "reply";
  body: string;
  to_email: string;
  requester_name: string | null;
  requester_email: string | null;
  agency_id: string;
  agency_name: string;
  sub_account_name: string | null;
};

const AGENCY_EMAIL_INTRO: Record<AgencyEmailRow["kind"], string> = {
  new: "New client ticket",
  handoff: "A client's chat needs a person",
  reply: "Your client replied",
};

/** The agency's notice about a client's message on its desk. Replying to it answers the client. */
export function supportAgencyEmail(r: AgencyEmailRow): PlatformEmail {
  const intro = AGENCY_EMAIL_INTRO[r.kind] ?? "Client ticket";
  const from = [r.requester_name, r.requester_email && r.requester_email !== r.requester_name ? `<${r.requester_email}>` : null].filter(Boolean).join(" ") || "a client";
  const link = appUrl() ? `${appUrl()}/agency/${r.agency_id}/help/clients/${r.thread_id}` : null;
  const replyTo = supportReplyAddress(r.thread_id);
  return {
    to: r.to_email,
    subject: `${intro}: #${r.number} ${r.subject}${r.sub_account_name ? ` (${r.sub_account_name})` : ""}`,
    text: [
      `${intro} from ${from}${r.sub_account_name ? ` in ${r.sub_account_name}` : ""}.`,
      r.body.slice(0, 4000),
      link ? `Open it: ${link}` : "",
      replyTo ? "Replying to this email answers your client (from your support email or the email you sign in with)." : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    fromName: `${r.agency_name} Support`,
    ...(replyTo ? { replyTo } : {}),
  };
}

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** The jobs tick: emails customers (new-ticket copies, replies), ASR's staff (unread notices) and agencies (client tickets). */
export async function runSupportEmails(run: Run, send: (m: PlatformEmail & { headers?: Record<string, string> }) => Promise<string | null> = sendPlatformEmail): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const customer = await run((tx) => tx.execute<CustomerEmailRow>(sql`select * from app.support_email_claim(20)`));
  for (const r of customer) {
    const link = appUrl() ? `${appUrl()}/support/${r.thread_id}` : null;
    try {
      // Our own Message-ID, so the customer's reply and later emails thread onto it.
      const messageId = `<support.${r.message_id}@${supportEmailDomain() ?? "asrmediapro.com"}>`;
      const email = supportCustomerEmail({ ...r, number: Number(r.number), refs: r.refs ?? [] }, link);
      await send({ ...email, headers: { ...email.headers, "Message-ID": messageId } });
      await run((tx) => tx.execute(sql`select app.support_email_sent(${r.message_id}::uuid, ${messageId})`));
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error("support email failed", error instanceof Error ? error.message : "error");
    }
  }
  const staff = await run((tx) => tx.execute<StaffEmailRow>(sql`select * from app.support_staff_email_claim(20)`));
  for (const r of staff) {
    try {
      await send(supportStaffEmail({ ...r, number: Number(r.number) }));
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error("support staff email failed", error instanceof Error ? error.message : "error");
    }
  }
  const agency = await run((tx) => tx.execute<AgencyEmailRow>(sql`select * from app.support_agency_email_claim(20)`));
  for (const r of agency) {
    try {
      await send(supportAgencyEmail({ ...r, number: Number(r.number) }));
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error("support agency email failed", error instanceof Error ? error.message : "error");
    }
  }
  return { sent, failed };
}

/** Plain text from an email's HTML when it has no text part. */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type ReceivedSupportEmail = { to: string[]; from: string; text: string | null; html: string | null; messageId: string | null; autoSubmitted?: boolean };
export type RecordEmailResult = "customer" | "staff" | "duplicate" | "unknown_thread" | "unknown_sender" | "not_ours" | "automated";

/** Adds a reply received by email to its thread (service role: the inbound webhook, after the signature check). */
export async function recordSupportEmail(run: Run, email: ReceivedSupportEmail): Promise<RecordEmailResult> {
  if (email.autoSubmitted) return "automated";
  const threadId = email.to.map((a) => parseSupportReplyAddress(a)).find(Boolean);
  if (!threadId) return "not_ours";
  const from = (/<([^<>]+)>/.exec(email.from)?.[1] ?? email.from).trim().toLowerCase();
  const raw = email.text?.trim() ? email.text : email.html ? htmlToPlain(email.html) : "";
  const body = stripQuotedReply(raw).slice(0, SUPPORT_BODY_MAX);
  const rows = await run((tx) => tx.execute<{ r: RecordEmailResult }>(sql`select app.support_record_email(${threadId}::uuid, ${from}, ${body}, ${email.messageId}) as r`));
  return rows[0]?.r ?? "unknown_thread";
}

/**
 * Resend's inbound webhook (email.received): checks the Standard Webhooks signature (RESEND_INBOUND_SECRET), fetches
 * the received email from Resend (the event carries no body) and adds it to its thread. "invalid" means a bad signature.
 */
export async function handleResendInbound(
  run: Run,
  raw: string,
  h: { id: string | null; timestamp: string | null; signature: string | null },
  f: typeof fetch = fetch,
): Promise<RecordEmailResult | "invalid" | "ignored"> {
  const secret = process.env.RESEND_INBOUND_SECRET;
  if (!secret || !verifyAuthHook(secret, h, raw)) return "invalid";
  let event: { type?: string; data?: { email_id?: string; to?: string[] } };
  try {
    event = JSON.parse(raw);
  } catch {
    return "ignored";
  }
  const emailId = event.data?.email_id;
  if (event.type !== "email.received" || !emailId || !/^[\w-]{1,100}$/.test(emailId)) return "ignored";
  // Not one of our reply addresses: nothing to fetch.
  if (!(event.data?.to ?? []).some((a) => parseSupportReplyAddress(a))) return "not_ours";
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await f(`https://api.resend.com/emails/receiving/${emailId}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Resend: received email ${res.status}`);
  const email = (await res.json()) as { to?: string[]; from?: string; text?: string | null; html?: string | null; message_id?: string; headers?: Record<string, string> | null };
  const headers = Object.fromEntries(Object.entries(email.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const auto = headers["auto-submitted"];
  return recordSupportEmail(run, {
    to: email.to ?? event.data?.to ?? [],
    from: email.from ?? "",
    text: email.text ?? null,
    html: email.html ?? null,
    messageId: email.message_id ?? null,
    autoSubmitted: (!!auto && auto.toLowerCase() !== "no") || !!headers["x-autoreply"] || /^(bulk|junk|list|auto_reply)$/i.test(headers.precedence ?? ""),
  });
}
