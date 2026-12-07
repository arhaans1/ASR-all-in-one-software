import { contacts, contactTasks, profiles, subAccounts, type UserTx } from "@asr/db";
import { aliasedTable, and, asc, desc, eq, gte, isNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { zonedTimeToUtc, ymdInZone } from "./availability";
import { contactDisplayName } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { parseTaskRepeat } from "./task-repeat";

/**
 * Contact tasks (docs/CONTACTS.md "Tasks"): follow-ups on a contact with an optional due time and an assignee.
 * Row-level security shows people the tasks of contacts they can see plus the tasks given to them; the database
 * checks the assignee is on the account's team and stamps who finished a task.
 */

export const TASK_VIEWS = { open: "All open", overdue: "Overdue", today: "Due today", upcoming: "Upcoming", no_date: "No due date", done: "Done" } as const;
export type TaskView = keyof typeof TASK_VIEWS;

const optionalText = (max: number) => z.string().trim().max(max).optional().default("");

/** A due time: "2026-12-05T15:30" or "2026-12-05 15:30" (the account's local time), "2026-12-05" (end of that day), or an ISO time with a zone. */
const dueInput = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .refine((v) => !v || parseDue(v, "UTC") !== null, "Use a date like 2026-12-05 or a date and time like 2026-12-05 15:30");

export const taskInput = z.object({
  title: z.string().trim().min(1, "Give the task a title").max(200),
  body: optionalText(5000),
  dueAt: dueInput,
  assignedUserId: z.string().uuid().nullable().optional(),
  /** "<every>:<unit>" (e.g. "1:weeks"), "" or null = doesn't repeat. Needs a due time. */
  repeat: z
    .string()
    .trim()
    .max(20)
    .nullish()
    .refine((v) => parseTaskRepeat(v) !== undefined, "Pick how often it repeats"),
});
export type TaskInput = z.input<typeof taskInput>;

/** Parses a due time (see dueInput) into an instant, reading zone-less times in `tz`. Null when it isn't one. */
export function parseDue(raw: string, tz: string): Date | null {
  const v = raw.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(v) && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = m[1]!.split("-").map(Number) as [number, number, number];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  const hhmm = m[2] ?? "23:59";
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  if (h > 23 || mi > 59) return null;
  return zonedTimeToUtc(m[1]!, hhmm, tz);
}

/** The start and end of the account's current day (its own time zone). */
function dayBounds(now: Date, tz: string) {
  const start = zonedTimeToUtc(ymdInZone(now, tz), "00:00", tz);
  const end = zonedTimeToUtc(ymdInZone(new Date(start.getTime() + 36 * 3_600_000), tz), "00:00", tz);
  return { start, end };
}

async function accountZone(tx: UserTx, subAccountId: string): Promise<string> {
  const [row] = await tx.select({ tz: subAccounts.timezone }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  return row?.tz || "Asia/Kolkata";
}

function friendly(error: unknown, action: string): never {
  const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
  const pg = ((error as { cause?: unknown }).cause ?? error) as { constraint_name?: string; constraint?: string };
  const constraint = pg.constraint_name ?? pg.constraint;
  if (constraint === "contact_tasks_repeat_due_check") throw new UserFacingError(NEEDS_DUE);
  if (code === "23514") throw new UserFacingError("Pick someone on this account's team.");
  if (code === "23503") throw new UserFacingError("That contact isn't in this account.");
  if (isPermissionDenied(error)) throw new UserFacingError(`You can't ${action} this task.`);
  throw error;
}

const NEEDS_DUE = "A repeating task needs a due date: the next one is due that much later.";

export async function createTask(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, contactId: string, input: TaskInput) {
  const data = taskInput.parse(input);
  const repeat = parseTaskRepeat(data.repeat) ?? null;
  if (repeat && !data.dueAt) throw new UserFacingError(NEEDS_DUE);
  const tz = await accountZone(tx, scope.subAccountId);
  try {
    const [row] = await tx
      .insert(contactTasks)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        contactId,
        title: data.title,
        body: data.body,
        dueAt: data.dueAt ? parseDue(data.dueAt, tz) : null,
        assignedUserId: data.assignedUserId ?? null,
        repeatEvery: repeat?.every ?? null,
        repeatUnit: repeat?.unit ?? null,
        createdBy: scope.userId,
      })
      .returning({ id: contactTasks.id });
    return row!.id;
  } catch (error) {
    friendly(error, "add");
  }
}

/** Changes a task's title, notes, due time, assignee or repeat (only the fields given). */
export async function updateTask(tx: UserTx, subAccountId: string, taskId: string, input: Partial<TaskInput>) {
  const data = taskInput.partial().parse(input);
  const tz = await accountZone(tx, subAccountId);
  const set: Partial<typeof contactTasks.$inferInsert> = {};
  if (data.title !== undefined) set.title = data.title;
  if (input.body !== undefined) set.body = data.body ?? "";
  if (input.dueAt !== undefined) set.dueAt = data.dueAt ? parseDue(data.dueAt, tz) : null;
  if (input.assignedUserId !== undefined) set.assignedUserId = data.assignedUserId ?? null;
  if (input.repeat !== undefined) {
    const repeat = parseTaskRepeat(data.repeat) ?? null;
    // Without a due time in this change, the database checks the task already has one.
    if (repeat && input.dueAt !== undefined && !data.dueAt) throw new UserFacingError(NEEDS_DUE);
    set.repeatEvery = repeat?.every ?? null;
    set.repeatUnit = repeat?.unit ?? null;
  }
  if (!Object.keys(set).length) return;
  try {
    const rows = await tx.update(contactTasks).set(set).where(and(eq(contactTasks.id, taskId), eq(contactTasks.subAccountId, subAccountId))).returning({ id: contactTasks.id });
    if (!rows.length) throw new UserFacingError("That task is gone, or you can't change it.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    friendly(error, "change");
  }
}

/**
 * Marks a task done or open again (the database records who finished it and when). Finishing a repeating task adds
 * the next one (database trigger contact_task_repeat), once: reopening and finishing it again doesn't add another.
 */
export async function setTaskDone(tx: UserTx, subAccountId: string, taskId: string, done: boolean) {
  const rows = await tx
    .update(contactTasks)
    .set({ status: done ? "done" : "open" })
    .where(and(eq(contactTasks.id, taskId), eq(contactTasks.subAccountId, subAccountId)))
    .returning({ id: contactTasks.id });
  if (!rows.length) throw new UserFacingError("That task is gone, or you can't change it.");
}

export async function deleteTask(tx: UserTx, subAccountId: string, taskId: string) {
  const rows = await tx.delete(contactTasks).where(and(eq(contactTasks.id, taskId), eq(contactTasks.subAccountId, subAccountId))).returning({ id: contactTasks.id });
  if (!rows.length) throw new UserFacingError("That task is gone, or you can't delete it.");
}

const assignee = aliasedTable(profiles, "assignee");

export type TaskRow = {
  id: string;
  title: string;
  body: string;
  dueAt: Date | null;
  status: "open" | "done";
  completedAt: Date | null;
  contactId: string;
  /** Null when the person can't open the contact (a task given to them on someone else's contact). */
  contactName: string | null;
  assignedUserId: string | null;
  assigneeName: string | null;
  /** How often it repeats (null: it doesn't). */
  repeatEvery: number | null;
  repeatUnit: string | null;
  createdBy: string | null;
  createdAt: Date;
};

const COLUMNS = {
  id: contactTasks.id,
  title: contactTasks.title,
  body: contactTasks.body,
  dueAt: contactTasks.dueAt,
  status: contactTasks.status,
  completedAt: contactTasks.completedAt,
  contactId: contactTasks.contactId,
  contactSeen: contacts.id,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  email: contacts.email,
  phone: contacts.phone,
  assignedUserId: contactTasks.assignedUserId,
  assigneeFullName: assignee.fullName,
  assigneeEmail: assignee.email,
  repeatEvery: contactTasks.repeatEvery,
  repeatUnit: contactTasks.repeatUnit,
  createdBy: contactTasks.createdBy,
  createdAt: contactTasks.createdAt,
};

function toRow(r: { contactSeen: string | null; firstName: string | null; lastName: string | null; email: string | null; phone: string | null; assigneeFullName: string | null; assigneeEmail: string | null; status: string } & Omit<TaskRow, "contactName" | "assigneeName" | "status">): TaskRow {
  const { contactSeen, firstName, lastName, email, phone, assigneeFullName, assigneeEmail, ...rest } = r;
  return {
    ...rest,
    status: r.status === "done" ? "done" : "open",
    contactName: contactSeen ? contactDisplayName({ firstName, lastName, email, phone }) : null,
    assigneeName: assigneeFullName || assigneeEmail || null,
  };
}

// A left join: row-level security hides contacts outside the person's scope, but a task given to them still shows.
function base(tx: UserTx) {
  return tx.select(COLUMNS).from(contactTasks).leftJoin(contacts, eq(contacts.id, contactTasks.contactId)).leftJoin(assignee, eq(assignee.id, contactTasks.assignedUserId));
}

/** A contact's tasks: open ones by due time (undated last), then the 20 most recently finished. */
export async function listContactTasks(tx: UserTx, subAccountId: string, contactId: string): Promise<TaskRow[]> {
  const where = and(eq(contactTasks.subAccountId, subAccountId), eq(contactTasks.contactId, contactId));
  const open = await base(tx).where(and(where, eq(contactTasks.status, "open"))).orderBy(sql`${contactTasks.dueAt} asc nulls last`, asc(contactTasks.createdAt)).limit(200);
  const done = await base(tx).where(and(where, eq(contactTasks.status, "done"))).orderBy(desc(contactTasks.completedAt)).limit(20);
  return [...open, ...done].map(toRow);
}

export type TaskQuery = { view?: TaskView; assignee?: string | "unassigned" | null; contactId?: string; limit?: number; now?: Date };

/** The account's tasks for the Tasks page and the MCP connector ("today" is the account's own day). */
export async function listTasks(tx: UserTx, subAccountId: string, q: TaskQuery = {}): Promise<TaskRow[]> {
  const view = q.view ?? "open";
  const now = q.now ?? new Date();
  const tz = await accountZone(tx, subAccountId);
  const { start: startOfDay, end: endOfDay } = dayBounds(now, tz);
  const conds: (SQL | undefined)[] = [eq(contactTasks.subAccountId, subAccountId), eq(contactTasks.status, view === "done" ? "done" : "open")];
  if (view === "overdue") conds.push(lt(contactTasks.dueAt, now));
  if (view === "today") conds.push(gte(contactTasks.dueAt, startOfDay), lt(contactTasks.dueAt, endOfDay));
  if (view === "upcoming") conds.push(gte(contactTasks.dueAt, endOfDay));
  if (view === "no_date") conds.push(isNull(contactTasks.dueAt));
  if (q.assignee === "unassigned") conds.push(isNull(contactTasks.assignedUserId));
  else if (q.assignee) conds.push(eq(contactTasks.assignedUserId, q.assignee));
  if (q.contactId) conds.push(eq(contactTasks.contactId, q.contactId));
  const order = view === "done" ? [desc(contactTasks.completedAt)] : [sql`${contactTasks.dueAt} asc nulls last`, asc(contactTasks.createdAt)];
  const rows = await base(tx)
    .where(and(...conds))
    .orderBy(...order)
    .limit(Math.min(Math.max(q.limit ?? 200, 1), 500));
  return rows.map(toRow);
}

/** Open tasks per view, for the Tasks page's tabs (same filters as listTasks). */
export async function taskCounts(tx: UserTx, subAccountId: string, q: Omit<TaskQuery, "view" | "limit" | "contactId"> = {}): Promise<Record<Exclude<TaskView, "done">, number>> {
  const now = q.now ?? new Date();
  const tz = await accountZone(tx, subAccountId);
  const { start: startOfDay, end: endOfDay } = dayBounds(now, tz);
  const who = q.assignee === "unassigned" ? sql` and assigned_user_id is null` : q.assignee ? sql` and assigned_user_id = ${q.assignee}::uuid` : sql``;
  const [r] = await tx.execute<{ open: number; overdue: number; today: number; upcoming: number; no_date: number }>(sql`
    select count(*)::int as open,
      count(*) filter (where due_at < ${now.toISOString()}::timestamptz)::int as overdue,
      count(*) filter (where due_at >= ${startOfDay.toISOString()}::timestamptz and due_at < ${endOfDay.toISOString()}::timestamptz)::int as today,
      count(*) filter (where due_at >= ${endOfDay.toISOString()}::timestamptz)::int as upcoming,
      count(*) filter (where due_at is null)::int as no_date
    from public.contact_tasks where sub_account_id = ${subAccountId}::uuid and status = 'open'${who}`);
  return { open: r?.open ?? 0, overdue: r?.overdue ?? 0, today: r?.today ?? 0, upcoming: r?.upcoming ?? 0, no_date: r?.no_date ?? 0 };
}

