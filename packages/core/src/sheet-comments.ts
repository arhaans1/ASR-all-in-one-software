import type { UserTx } from "@asr/db";
import { profiles, sheetComments } from "@asr/db/schema";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { randomUUID } from "node:crypto";
import { docMentionCandidates } from "./mention-candidates";
import { isPermissionDenied, UserFacingError } from "./errors";
import { mentionedTeam } from "./note-mentions";
import { findTab, parseA1, rangeA1, type SheetCommentThreadView } from "./sheet-format";
import { getSheet, type SheetScope } from "./sheets";

/**
 * Sheet comments (docs/SHEETS.md "Comments"), Google Sheets style: a thread on a cell, replies, @mentions, resolve and
 * reopen. Runs as the person: anyone who can view the sheet comments (unless it's in the bin), people edit and delete
 * their own, docs.delete deletes anyone's, and only editors move a thread to another cell (the database checks every
 * rule; see 0843_sheet_comments_fns.sql).
 */

export const SHEET_COMMENT_MAX = 10_000;

export type SheetCommentItem = {
  id: string;
  parentId: string | null;
  body: string;
  mentions: { userId: string; name: string }[];
  createdBy: string | null;
  createdByName: string;
  createdAt: Date;
  editedAt: Date | null;
};

export type SheetCommentThread = SheetCommentItem & {
  tabId: string;
  /** The tab's name now ("" when the tab was deleted). */
  tab: string;
  cell: string;
  resolvedAt: Date | null;
  resolvedByName: string | null;
  replies: SheetCommentItem[];
};

const author = alias(profiles, "comment_author");
const resolver = alias(profiles, "comment_resolver");
const nameOf = (p: typeof author | typeof resolver) => sql<string | null>`coalesce(nullif(${p.fullName}, ''), ${p.email})`;

function denied(error: unknown, message: string): never {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  throw error;
}

function cleanBody(body: string): string {
  const clean = (body ?? "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) throw new UserFacingError("Write a comment first.");
  if (clean.length > SHEET_COMMENT_MAX) throw new UserFacingError("That comment is too long (10,000 characters at most).");
  return clean;
}

/** A sheet's comment threads, oldest first, each with its replies. */
export async function listSheetComments(tx: UserTx, subAccountId: string, sheetId: string, opts: { tabNames?: Record<string, string> } = {}): Promise<SheetCommentThread[]> {
  const rows = await tx
    .select({
      id: sheetComments.id,
      parentId: sheetComments.parentId,
      tabId: sheetComments.tabId,
      cell: sheetComments.cell,
      body: sheetComments.body,
      mentions: sheetComments.mentions,
      createdBy: sheetComments.createdBy,
      createdByName: nameOf(author),
      createdAt: sheetComments.createdAt,
      editedAt: sheetComments.editedAt,
      resolvedAt: sheetComments.resolvedAt,
      resolvedByName: nameOf(resolver),
    })
    .from(sheetComments)
    .leftJoin(author, eq(author.id, sheetComments.createdBy))
    .leftJoin(resolver, eq(resolver.id, sheetComments.resolvedBy))
    .where(and(eq(sheetComments.subAccountId, subAccountId), eq(sheetComments.sheetId, sheetId)))
    .orderBy(asc(sheetComments.createdAt), asc(sheetComments.id));
  if (!rows.length) return [];
  let tabNames = opts.tabNames;
  if (!tabNames) {
    const s = await getSheet(tx, subAccountId, sheetId);
    tabNames = s ? Object.fromEntries(Object.values(s.data.sheets).map((t) => [t.id, t.name])) : {};
  }
  const names = new Map<string, string>();
  for (const r of rows) if (r.createdBy && r.createdByName) names.set(r.createdBy, r.createdByName);
  const missing = [...new Set(rows.flatMap((r) => r.mentions))].filter((id) => !names.has(id));
  if (missing.length) for (const p of await docMentionCandidates(tx, subAccountId)) names.set(p.userId, p.name);
  const item = (r: (typeof rows)[number]): SheetCommentItem => ({
    id: r.id,
    parentId: r.parentId,
    body: r.body,
    mentions: r.mentions.map((id) => ({ userId: id, name: names.get(id) ?? "Someone" })),
    createdBy: r.createdBy,
    createdByName: r.createdByName ?? "Someone",
    createdAt: r.createdAt,
    editedAt: r.editedAt,
  });
  const threads = new Map<string, SheetCommentThread>();
  for (const r of rows) {
    if (r.parentId) continue;
    threads.set(r.id, { ...item(r), tabId: r.tabId!, tab: tabNames[r.tabId!] ?? "", cell: r.cell!, resolvedAt: r.resolvedAt, resolvedByName: r.resolvedByName, replies: [] });
  }
  for (const r of rows) if (r.parentId) threads.get(r.parentId)?.replies.push(item(r));
  return [...threads.values()];
}

/** Threads as the editor's comment panel takes them (plain JSON). */
export function sheetCommentViews(threads: SheetCommentThread[]): SheetCommentThreadView[] {
  const view = (c: SheetCommentItem) => ({
    id: c.id,
    body: c.body,
    createdBy: c.createdBy,
    createdByName: c.createdByName,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt ? c.editedAt.toISOString() : null,
  });
  return threads.filter((t) => t.tab).map((t) => ({ ...view(t), tabId: t.tabId, cell: t.cell, resolved: !!t.resolvedAt, replies: t.replies.map(view) }));
}

/** Changes when any comment on the sheet is added, edited, resolved or deleted (the editor polls it). */
export async function sheetCommentsStamp(tx: UserTx, subAccountId: string, sheetId: string): Promise<string> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int`, at: sql<string | null>`max(${sheetComments.updatedAt})::text` })
    .from(sheetComments)
    .where(and(eq(sheetComments.subAccountId, subAccountId), eq(sheetComments.sheetId, sheetId)));
  return `${row?.n ?? 0}:${row?.at ?? ""}`;
}

export type AddSheetCommentInput = {
  body: string;
  /** A reply to this thread. */
  parentId?: string | null;
  /** For a new thread: the tab (name or id; default the first tab) and the cell ("B3"; a range uses its first cell). */
  tab?: string | null;
  cell?: string | null;
};

/** Adds a comment or a reply; alerts the people it @mentions, and the sheet's creator or the others in the thread. */
export async function addSheetComment(tx: UserTx, scope: SheetScope, sheetId: string, input: AddSheetCommentInput): Promise<{ id: string; threadId: string; tabId: string | null; cell: string | null }> {
  const body = cleanBody(input.body);
  const sheet = await getSheet(tx, scope.subAccountId, sheetId);
  if (!sheet) throw new UserFacingError("No sheet with that id in this client account.");
  if (sheet.archivedAt) throw new UserFacingError("This sheet is archived. Restore it to comment.");
  let tabId: string | null = null;
  let cell: string | null = null;
  if (!input.parentId) {
    const probe = input.cell ? parseA1(input.cell) : null;
    const tab = findTab(sheet.data, probe?.tab ?? input.tab ?? null);
    if (!input.cell) throw new UserFacingError("Say which cell the comment is on, e.g. B3.");
    const { range } = parseA1(input.cell, { rows: tab.rowCount, columns: tab.columnCount });
    tabId = tab.id;
    cell = rangeA1({ startRow: range.startRow, endRow: range.startRow, startColumn: range.startColumn, endColumn: range.startColumn });
  }
  const mentions = body.includes("@") ? mentionedTeam(body, await docMentionCandidates(tx, scope.subAccountId)) : [];
  const id = randomUUID();
  try {
    await tx.insert(sheetComments).values({ id, agencyId: scope.agencyId, subAccountId: scope.subAccountId, sheetId, parentId: input.parentId ?? null, tabId, cell, body, mentions, createdBy: scope.userId });
  } catch (error) {
    if (error instanceof Error && /same sheet/.test(`${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}`)) throw new UserFacingError("Replies go under a comment on this sheet.");
    denied(error, "You can't comment on this sheet.");
  }
  // A reply reopens a resolved thread.
  if (input.parentId) await tx.update(sheetComments).set({ resolvedAt: null }).where(and(eq(sheetComments.id, input.parentId), isNotNull(sheetComments.resolvedAt)));
  await tx.execute(sql`select app.notify_sheet_comment(${id}::uuid)`);
  return { id, threadId: input.parentId ?? id, tabId, cell };
}

/** Changes the text of one's own comment (people newly @mentioned are alerted). */
export async function editSheetComment(tx: UserTx, scope: SheetScope, commentId: string, body: string) {
  const clean = cleanBody(body);
  const mentions = clean.includes("@") ? mentionedTeam(clean, await docMentionCandidates(tx, scope.subAccountId)) : [];
  const rows = await tx
    .update(sheetComments)
    .set({ body: clean, mentions })
    .where(and(eq(sheetComments.id, commentId), eq(sheetComments.subAccountId, scope.subAccountId)))
    .returning({ id: sheetComments.id })
    .catch((e) => denied(e, "You can only edit your own comments."));
  if (!rows.length) throw new UserFacingError("No comment with that id on this account's sheets.");
  await tx.execute(sql`select app.notify_sheet_comment(${commentId}::uuid)`);
}

/** Resolves (or reopens) a thread. Anyone who can comment can. */
export async function setSheetCommentResolved(tx: UserTx, subAccountId: string, commentId: string, resolved: boolean) {
  const [row] = await tx.select({ parentId: sheetComments.parentId }).from(sheetComments).where(and(eq(sheetComments.id, commentId), eq(sheetComments.subAccountId, subAccountId)));
  if (!row) throw new UserFacingError("No comment with that id on this account's sheets.");
  const threadId = row.parentId ?? commentId;
  const rows = await tx
    .update(sheetComments)
    .set({ resolvedAt: resolved ? new Date() : null })
    .where(and(eq(sheetComments.id, threadId), eq(sheetComments.subAccountId, subAccountId)))
    .returning({ id: sheetComments.id })
    .catch((e) => denied(e, "You can't change comments on this sheet."));
  if (!rows.length) throw new UserFacingError("You can't change comments on this sheet.");
  return { threadId };
}

/** Deletes a comment (a thread goes with its replies). One's own, or anyone's with docs.delete. */
export async function deleteSheetComment(tx: UserTx, subAccountId: string, commentId: string): Promise<{ sheetId: string; threadDeleted: boolean }> {
  const rows = await tx
    .delete(sheetComments)
    .where(and(eq(sheetComments.id, commentId), eq(sheetComments.subAccountId, subAccountId)))
    .returning({ sheetId: sheetComments.sheetId, parentId: sheetComments.parentId })
    .catch((e) => denied(e, "You can only delete your own comments."));
  if (!rows.length) throw new UserFacingError("You can only delete your own comments (or that comment is gone).");
  return { sheetId: rows[0]!.sheetId, threadDeleted: !rows[0]!.parentId };
}

/**
 * Moves threads to where the editor now shows them (rows or columns were inserted or deleted, cells cut and pasted).
 * Editors only; threads of other sheets and unknown ids are ignored. Returns how many moved.
 */
export async function moveSheetComments(tx: UserTx, subAccountId: string, sheetId: string, places: Record<string, { tabId: string; cell: string }>): Promise<number> {
  const ids = Object.keys(places);
  if (!ids.length) return 0;
  const threads = await tx
    .select({ id: sheetComments.id, tabId: sheetComments.tabId, cell: sheetComments.cell })
    .from(sheetComments)
    .where(and(eq(sheetComments.subAccountId, subAccountId), eq(sheetComments.sheetId, sheetId), isNull(sheetComments.parentId)));
  let n = 0;
  for (const t of threads) {
    const p = places[t.id];
    if (!p || (p.tabId === t.tabId && p.cell === t.cell)) continue;
    await tx
      .update(sheetComments)
      .set({ tabId: p.tabId, cell: p.cell })
      .where(eq(sheetComments.id, t.id))
      .catch((e) => denied(e, "Only people who can edit the sheet move comments."));
    n++;
  }
  return n;
}

/** The sheet a comment is on, and its thread (null when there's no such comment). */
export async function sheetOfComment(tx: UserTx, subAccountId: string, commentId: string): Promise<{ sheetId: string; threadId: string } | null> {
  const [row] = await tx
    .select({ sheetId: sheetComments.sheetId, parentId: sheetComments.parentId })
    .from(sheetComments)
    .where(and(eq(sheetComments.id, commentId), eq(sheetComments.subAccountId, subAccountId)));
  return row ? { sheetId: row.sheetId, threadId: row.parentId ?? commentId } : null;
}
