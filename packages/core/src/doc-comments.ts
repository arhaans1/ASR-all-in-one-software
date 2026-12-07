import type { UserTx } from "@asr/db";
import { docComments, docs, profiles } from "@asr/db/schema";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { anchorCommentInHtml, commentIdsInHtml, removeCommentMark, sanitizeDocHtml } from "./doc-format";
import { DocConflictError, getDoc, type DocScope } from "./docs";
import { isPermissionDenied, UserFacingError } from "./errors";
import { mentionedTeam } from "./note-mentions";

/**
 * Doc comments (docs/DOCS.md "Comments"), Google Docs style: a comment on a piece of text (highlighted in the doc by a
 * comment mark, so it follows the text through edits) or on the whole doc, replies, @mentions, resolve and reopen.
 * Runs as the person: anyone who can view the doc comments (unless its comments are off), people edit and delete
 * their own comments, docs.delete deletes anyone's (the database checks every rule; see 0803_doc_comments_fns.sql).
 */

export const DOC_COMMENT_MAX = 10_000;
export const DOC_COMMENT_QUOTE_MAX = 2_000;

export type DocCommentItem = {
  id: string;
  parentId: string | null;
  body: string;
  mentions: { userId: string; name: string }[];
  createdBy: string | null;
  createdByName: string;
  createdAt: Date;
  editedAt: Date | null;
};

export type DocCommentThread = DocCommentItem & {
  /** The text it was made on (null: about the whole doc). */
  quote: string | null;
  /** The text is still highlighted in the doc (false once that text was deleted). */
  anchored: boolean;
  resolvedAt: Date | null;
  resolvedByName: string | null;
  replies: DocCommentItem[];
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
  if (clean.length > DOC_COMMENT_MAX) throw new UserFacingError("That comment is too long (10,000 characters at most).");
  return clean;
}

/** The people who can be @mentioned on a doc: everyone who works in the account (and the agency) and can open its docs. */
export async function docMentionCandidates(tx: UserTx, subAccountId: string): Promise<{ userId: string; name: string }[]> {
  const rows = await tx.execute<{ user_id: string; name: string }>(sql`select user_id, name from app.doc_mention_candidates(${subAccountId}::uuid)`);
  return rows.map((r) => ({ userId: r.user_id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** A doc's comment threads, oldest first, each with its replies. */
export async function listDocComments(tx: UserTx, subAccountId: string, docId: string, opts: { html?: string } = {}): Promise<DocCommentThread[]> {
  const html = opts.html ?? (await tx.select({ html: docs.html }).from(docs).where(and(eq(docs.id, docId), eq(docs.subAccountId, subAccountId))))[0]?.html ?? "";
  const rows = await tx
    .select({
      id: docComments.id,
      parentId: docComments.parentId,
      body: docComments.body,
      quote: docComments.quote,
      mentions: docComments.mentions,
      createdBy: docComments.createdBy,
      createdByName: nameOf(author),
      createdAt: docComments.createdAt,
      editedAt: docComments.editedAt,
      resolvedAt: docComments.resolvedAt,
      resolvedByName: nameOf(resolver),
    })
    .from(docComments)
    .leftJoin(author, eq(author.id, docComments.createdBy))
    .leftJoin(resolver, eq(resolver.id, docComments.resolvedBy))
    .where(and(eq(docComments.subAccountId, subAccountId), eq(docComments.docId, docId)))
    .orderBy(asc(docComments.createdAt), asc(docComments.id));
  const names = new Map<string, string>();
  for (const r of rows) if (r.createdBy && r.createdByName) names.set(r.createdBy, r.createdByName);
  const missing = [...new Set(rows.flatMap((r) => r.mentions))].filter((id) => !names.has(id));
  if (missing.length) for (const p of await docMentionCandidates(tx, subAccountId)) names.set(p.userId, p.name);
  const marked = commentIdsInHtml(html);
  const item = (r: (typeof rows)[number]): DocCommentItem => ({
    id: r.id,
    parentId: r.parentId,
    body: r.body,
    mentions: r.mentions.map((id) => ({ userId: id, name: names.get(id) ?? "Someone" })),
    createdBy: r.createdBy,
    createdByName: r.createdByName ?? "Someone",
    createdAt: r.createdAt,
    editedAt: r.editedAt,
  });
  const threads = new Map<string, DocCommentThread>();
  for (const r of rows) {
    if (r.parentId) continue;
    threads.set(r.id, { ...item(r), quote: r.quote, anchored: !!r.quote && marked.has(r.id), resolvedAt: r.resolvedAt, resolvedByName: r.resolvedByName, replies: [] });
  }
  for (const r of rows) if (r.parentId) threads.get(r.parentId)?.replies.push(item(r));
  return [...threads.values()];
}

/**
 * Saves a doc's comment highlights (the HTML must be the doc as it is with only comment marks added or removed).
 * Works for people who can only view the doc. Throws DocConflictError when the doc changed since baseRevision.
 */
export async function saveDocCommentMarks(tx: UserTx, docId: string, html: string, baseRevision: number): Promise<number> {
  let revision: number;
  try {
    const rows = await tx.execute<{ r: number }>(sql`select app.doc_save_comment_marks(${docId}::uuid, ${sanitizeDocHtml(html)}, ${baseRevision}::int) as r`);
    revision = Number(rows[0]?.r);
  } catch (error) {
    if (error instanceof Error && /Only comment highlights/.test(`${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}`)) {
      throw new UserFacingError("Only comment highlights can be saved this way.");
    }
    denied(error, "Comments are off for this doc, or it's in the bin.");
  }
  if (revision < 0) throw new DocConflictError(-revision);
  return revision;
}

export type AddDocCommentInput = {
  body: string;
  /** A reply to this thread. */
  parentId?: string | null;
  /** The text the comment is on (none: the whole doc). */
  quote?: string | null;
  /**
   * Highlight `quote` in the doc here, by finding the text (AI apps). The app's editor highlights the exact selection
   * itself and saves it with the doc, so it leaves this off.
   */
  anchor?: boolean;
};

/** Adds a comment or a reply; alerts the people it @mentions, and the doc's creator or the others in the thread. */
export async function addDocComment(tx: UserTx, scope: DocScope, docId: string, input: AddDocCommentInput): Promise<{ id: string; anchored: boolean; revision?: number }> {
  const body = cleanBody(input.body);
  const doc = await getDoc(tx, scope.subAccountId, docId);
  if (!doc) throw new UserFacingError("No doc with that id in this client account.");
  if (doc.archivedAt) throw new UserFacingError("This doc is in the bin. Restore it to comment.");
  if (!doc.allowComments) throw new UserFacingError("Comments are off for this doc.");
  const quote = input.parentId ? null : input.quote?.replace(/\s+/g, " ").trim().slice(0, DOC_COMMENT_QUOTE_MAX) || null;
  const mentions = body.includes("@") ? mentionedTeam(body, await docMentionCandidates(tx, scope.subAccountId)) : [];
  const id = randomUUID();
  const marked = quote && input.anchor ? anchorCommentInHtml(doc.html, id, quote) : null;
  if (quote && input.anchor && !marked) {
    throw new UserFacingError(`"${quote.slice(0, 80)}" isn't in the doc. Quote the text exactly as it appears (within one paragraph), or leave quote out to comment on the whole doc.`);
  }
  try {
    await tx.insert(docComments).values({ id, agencyId: scope.agencyId, subAccountId: scope.subAccountId, docId, parentId: input.parentId ?? null, body, quote, mentions, createdBy: scope.userId });
  } catch (error) {
    if (error instanceof Error && /same doc/.test(`${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}`)) throw new UserFacingError("Replies go under a comment on this doc.");
    denied(error, "You can't comment on this doc.");
  }
  // A reply reopens a resolved thread.
  if (input.parentId) await tx.update(docComments).set({ resolvedAt: null }).where(and(eq(docComments.id, input.parentId), isNotNull(docComments.resolvedAt)));
  const revision = marked ? await saveDocCommentMarks(tx, docId, marked, doc.revision) : undefined;
  const anchored = !!marked;
  await tx.execute(sql`select app.notify_doc_comment(${id}::uuid)`);
  return { id, anchored, revision };
}

/** Changes the text of one's own comment (people newly @mentioned are alerted). */
export async function editDocComment(tx: UserTx, scope: DocScope, commentId: string, body: string) {
  const clean = cleanBody(body);
  const mentions = clean.includes("@") ? mentionedTeam(clean, await docMentionCandidates(tx, scope.subAccountId)) : [];
  const rows = await tx
    .update(docComments)
    .set({ body: clean, mentions })
    .where(and(eq(docComments.id, commentId), eq(docComments.subAccountId, scope.subAccountId)))
    .returning({ id: docComments.id })
    .catch((e) => denied(e, "You can only edit your own comments."));
  if (!rows.length) throw new UserFacingError("No comment with that id on this account's docs.");
  await tx.execute(sql`select app.notify_doc_comment(${commentId}::uuid)`);
}

/** Resolves (or reopens) a thread. Anyone who can comment can. */
export async function setDocCommentResolved(tx: UserTx, subAccountId: string, commentId: string, resolved: boolean) {
  const [row] = await tx.select({ parentId: docComments.parentId }).from(docComments).where(and(eq(docComments.id, commentId), eq(docComments.subAccountId, subAccountId)));
  if (!row) throw new UserFacingError("No comment with that id on this account's docs.");
  const threadId = row.parentId ?? commentId;
  const rows = await tx
    .update(docComments)
    .set({ resolvedAt: resolved ? new Date() : null })
    .where(and(eq(docComments.id, threadId), eq(docComments.subAccountId, subAccountId)))
    .returning({ id: docComments.id })
    .catch((e) => denied(e, "You can't change comments on this doc."));
  if (!rows.length) throw new UserFacingError("You can't change comments on this doc.");
  return { threadId };
}

/**
 * Deletes a comment (a thread goes with its replies, and its highlight leaves the doc). One's own, or anyone's with
 * docs.delete.
 */
export async function deleteDocComment(tx: UserTx, subAccountId: string, commentId: string): Promise<{ docId: string; threadDeleted: boolean; revision?: number }> {
  const rows = await tx
    .delete(docComments)
    .where(and(eq(docComments.id, commentId), eq(docComments.subAccountId, subAccountId)))
    .returning({ docId: docComments.docId, parentId: docComments.parentId })
    .catch((e) => denied(e, "You can only delete your own comments."));
  if (!rows.length) throw new UserFacingError("You can only delete your own comments (or that comment is gone).");
  const { docId, parentId } = rows[0]!;
  if (parentId) return { docId, threadDeleted: false };
  const doc = await getDoc(tx, subAccountId, docId);
  if (!doc || doc.archivedAt || !commentIdsInHtml(doc.html).has(commentId)) return { docId, threadDeleted: true };
  const revision = await saveDocCommentMarks(tx, docId, removeCommentMark(doc.html, commentId), doc.revision).catch(() => undefined);
  return { docId, threadDeleted: true, revision };
}

/** Turns a doc's comments on or off (editors). Off: no new comments or replies; the ones there stay. */
export async function setDocCommenting(tx: UserTx, scope: DocScope, docId: string, allow: boolean) {
  const rows = await tx
    .update(docs)
    .set({ allowComments: allow })
    .where(and(eq(docs.id, docId), eq(docs.subAccountId, scope.subAccountId)))
    .returning({ id: docs.id })
    .catch((e) => denied(e, "Only people who can edit this doc can turn its comments on or off."));
  if (!rows.length) throw new UserFacingError("Only people who can edit this doc can turn its comments on or off.");
}

/**
 * After a doc's content was replaced by text that has no highlights (an AI app's Markdown, a restored version):
 * highlights again the open threads whose text is still in the doc. Returns how many came back.
 */
export async function reanchorDocComments(tx: UserTx, subAccountId: string, docId: string): Promise<number> {
  const doc = await getDoc(tx, subAccountId, docId);
  if (!doc || doc.archivedAt) return 0;
  const marked = commentIdsInHtml(doc.html);
  const lost = (await listDocComments(tx, subAccountId, docId, { html: doc.html })).filter((t) => t.quote && !t.resolvedAt && !marked.has(t.id));
  let html = doc.html;
  let n = 0;
  for (const t of lost) {
    const next = anchorCommentInHtml(html, t.id, t.quote!);
    if (next) {
      html = next;
      n++;
    }
  }
  if (n) await saveDocCommentMarks(tx, docId, html, doc.revision);
  return n;
}

/** The doc a comment is on, and its thread (null when there's no such comment). */
export async function docOfComment(tx: UserTx, subAccountId: string, commentId: string): Promise<{ docId: string; threadId: string } | null> {
  const [row] = await tx
    .select({ docId: docComments.docId, parentId: docComments.parentId })
    .from(docComments)
    .where(and(eq(docComments.id, commentId), eq(docComments.subAccountId, subAccountId)));
  return row ? { docId: row.docId, threadId: row.parentId ?? commentId } : null;
}
