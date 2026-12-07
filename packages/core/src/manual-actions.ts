import { contacts, manualActions, profiles, workflows, type UserTx } from "@asr/db";
import { aliasedTable, and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { MANUAL_ACTION_LABELS, type ManualActionKind } from "./workflow-schema";

/**
 * Manual actions (docs/AUTOMATIONS-MCP.md "Manual actions"; GHL's Manual Actions): calls, WhatsApp messages and emails
 * an automation's "Manual action" step asks the team to do by hand. The run waits at the step until someone marks the
 * action done or skips it here; the database then wakes the run. Row-level security shows people the actions on
 * contacts they can see plus the ones given to them; they can only finish, skip, note or hand over open ones.
 */

export const MANUAL_ACTION_VIEWS = { pending: "To do", done: "Done", skipped: "Skipped" } as const;
export type ManualActionView = keyof typeof MANUAL_ACTION_VIEWS;

export type ManualActionRow = {
  id: string;
  kind: ManualActionKind;
  label: string;
  title: string;
  instructions: string;
  status: "pending" | "done" | "skipped" | "cancelled";
  note: string;
  contactId: string;
  /** Null when the person can't open the contact (an action given to them on someone else's contact). */
  contactName: string | null;
  phone: string | null;
  email: string | null;
  workflowId: string;
  /** Null when the person can't see automations. */
  workflowName: string | null;
  assignedUserId: string | null;
  assigneeName: string | null;
  completedByName: string | null;
  completedAt: Date | null;
  createdAt: Date;
};

const assignee = aliasedTable(profiles, "assignee");
const finisher = aliasedTable(profiles, "finisher");

const COLUMNS = {
  id: manualActions.id,
  kind: manualActions.kind,
  title: manualActions.title,
  instructions: manualActions.instructions,
  status: manualActions.status,
  note: manualActions.note,
  contactId: manualActions.contactId,
  contactSeen: contacts.id,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  email: contacts.email,
  phone: contacts.phone,
  workflowId: manualActions.workflowId,
  workflowName: workflows.name,
  assignedUserId: manualActions.assignedUserId,
  assigneeFullName: assignee.fullName,
  assigneeEmail: assignee.email,
  finisherFullName: finisher.fullName,
  finisherEmail: finisher.email,
  completedAt: manualActions.completedAt,
  createdAt: manualActions.createdAt,
};

const asKind = (k: string): ManualActionKind => (k in MANUAL_ACTION_LABELS ? (k as ManualActionKind) : "other");

export type ManualActionQuery = { view?: ManualActionView; assignee?: string | "unassigned" | null; contactId?: string; limit?: number };

/** The account's manual actions: open ones oldest first (the order to work through them), finished ones newest first. */
export async function listManualActions(tx: UserTx, subAccountId: string, q: ManualActionQuery = {}): Promise<ManualActionRow[]> {
  const view = q.view ?? "pending";
  const conds: (SQL | undefined)[] = [eq(manualActions.subAccountId, subAccountId), eq(manualActions.status, view)];
  if (q.assignee === "unassigned") conds.push(isNull(manualActions.assignedUserId));
  else if (q.assignee) conds.push(eq(manualActions.assignedUserId, q.assignee));
  if (q.contactId) conds.push(eq(manualActions.contactId, q.contactId));
  const rows = await tx
    .select(COLUMNS)
    .from(manualActions)
    // Left joins: row-level security may hide the contact (an action given to the person) or the automation.
    .leftJoin(contacts, eq(contacts.id, manualActions.contactId))
    .leftJoin(workflows, eq(workflows.id, manualActions.workflowId))
    .leftJoin(assignee, eq(assignee.id, manualActions.assignedUserId))
    .leftJoin(finisher, eq(finisher.id, manualActions.completedBy))
    .where(and(...conds))
    .orderBy(...(view === "pending" ? [asc(manualActions.createdAt)] : [desc(manualActions.completedAt)]))
    .limit(Math.min(Math.max(q.limit ?? 200, 1), 500));
  return rows.map((r) => {
    const kind = asKind(r.kind);
    return {
      id: r.id,
      kind,
      label: MANUAL_ACTION_LABELS[kind],
      title: r.title,
      instructions: r.instructions,
      status: r.status as ManualActionRow["status"],
      note: r.note,
      contactId: r.contactId,
      contactName: r.contactSeen ? contactDisplayName({ firstName: r.firstName, lastName: r.lastName, email: r.email, phone: r.phone }) : null,
      phone: r.contactSeen ? r.phone : null,
      email: r.contactSeen ? r.email : null,
      workflowId: r.workflowId,
      workflowName: r.workflowName,
      assignedUserId: r.assignedUserId,
      assigneeName: r.assigneeFullName || r.assigneeEmail || null,
      completedByName: r.finisherFullName || r.finisherEmail || null,
      completedAt: r.completedAt,
      createdAt: r.createdAt,
    };
  });
}

/** Open manual actions: all, given to `userId`, and given to nobody (the queue's tabs and the menu badge). */
export async function manualActionCounts(tx: UserTx, subAccountId: string, userId: string): Promise<{ all: number; mine: number; unassigned: number }> {
  const [r] = await tx.execute<{ all: number; mine: number; unassigned: number }>(sql`
    select count(*)::int as all,
      count(*) filter (where assigned_user_id = ${userId}::uuid)::int as mine,
      count(*) filter (where assigned_user_id is null)::int as unassigned
    from public.manual_actions where sub_account_id = ${subAccountId}::uuid and status = 'pending'`);
  return { all: Number(r?.all ?? 0), mine: Number(r?.mine ?? 0), unassigned: Number(r?.unassigned ?? 0) };
}

const finishInput = z.object({
  outcome: z.enum(["done", "skipped"]),
  note: z.string().trim().max(2000, "Keep the note under 2,000 characters.").optional().default(""),
});

function friendly(error: unknown): never {
  if (error instanceof UserFacingError) throw error;
  const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
  const message = ((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "").toString();
  if (code === "23514" && /team/.test(message)) throw new UserFacingError("Pick someone on this account's team.");
  if (code === "23514") throw new UserFacingError("Someone already dealt with this action.");
  if (isPermissionDenied(error)) throw new UserFacingError("You can't change this action.");
  throw error;
}

/** Marks open actions done or skipped (with an optional note); their automations carry on at once. Returns how many changed. */
export async function finishManualActions(tx: UserTx, subAccountId: string, ids: string[], input: z.input<typeof finishInput>): Promise<number> {
  const data = finishInput.parse(input);
  const list = [...new Set(ids)].filter((id) => z.string().uuid().safeParse(id).success).slice(0, 200);
  if (!list.length) throw new UserFacingError("Choose an action.");
  try {
    const rows = await tx
      .update(manualActions)
      .set({ status: data.outcome, note: data.note })
      .where(and(eq(manualActions.subAccountId, subAccountId), inArray(manualActions.id, list), eq(manualActions.status, "pending")))
      .returning({ id: manualActions.id });
    if (!rows.length) throw new UserFacingError(list.length === 1 ? "Someone already dealt with this action, or it's gone." : "Someone already dealt with these actions.");
    return rows.length;
  } catch (error) {
    friendly(error);
  }
}

/** Gives an open action to a teammate (null: anyone). */
export async function assignManualAction(tx: UserTx, subAccountId: string, id: string, userId: string | null): Promise<void> {
  if (!z.string().uuid().safeParse(id).success) throw new UserFacingError("That action is gone.");
  if (userId !== null && !z.string().uuid().safeParse(userId).success) throw new UserFacingError("Pick someone on this account's team.");
  try {
    const rows = await tx
      .update(manualActions)
      .set({ assignedUserId: userId })
      .where(and(eq(manualActions.subAccountId, subAccountId), eq(manualActions.id, id), eq(manualActions.status, "pending")))
      .returning({ id: manualActions.id });
    if (!rows.length) throw new UserFacingError("Someone already dealt with this action, or it's gone.");
  } catch (error) {
    friendly(error);
  }
}

/** A wa.me link for a phone number in E.164 ("+919876543210" → "https://wa.me/919876543210"); null without one. */
export function whatsappLink(phone: string | null): string | null {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  return digits.length >= 8 ? `https://wa.me/${digits}` : null;
}
