import type { UserTx } from "@asr/db";
import { docs, profiles } from "@asr/db/schema";
import { and, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { docSnippet } from "./doc-text";
import type { DocSource } from "./docs";

/**
 * The docs list (the Library and the Docs page), in its own module: docs.ts loads the doc converters (marked,
 * sanitize-html, turndown), which the Library doesn't need just to list docs (docs/ARCHITECTURE.md "Cold starts").
 */

export const DOC_LIST_LIMIT = 200;

export type DocListItem = {
  id: string;
  title: string;
  snippet: string;
  source: DocSource;
  folderId: string | null;
  libraryFolder: string | null;
  updatedAt: Date;
  /** When the title or text last changed (comment highlights don't count). */
  editedAt: Date;
  createdAt: Date;
  updatedByName: string | null;
  archivedAt: Date | null;
  hasOriginal: boolean;
};

const editor = alias(profiles, "doc_editor");

/** Docs in the account, newest change first: the live ones, or the bin. `query` matches the title or the text. */
export async function listDocs(
  tx: UserTx,
  subAccountId: string,
  opts: { query?: string; bin?: boolean; folderId?: string | null; libraryFolder?: string | null; limit?: number } = {},
): Promise<DocListItem[]> {
  const q = opts.query?.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await tx
    .select({
      id: docs.id,
      title: docs.title,
      text: sql<string>`left(${docs.text}, 400)`,
      source: docs.source,
      folderId: docs.folderId,
      libraryFolder: docs.libraryFolder,
      updatedAt: docs.updatedAt,
      editedAt: docs.editedAt,
      createdAt: docs.createdAt,
      archivedAt: docs.archivedAt,
      originalPath: docs.originalPath,
      updatedByName: sql<string | null>`coalesce(nullif(${editor.fullName}, ''), ${editor.email})`,
    })
    .from(docs)
    .leftJoin(editor, eq(editor.id, docs.updatedBy))
    .where(
      and(
        eq(docs.subAccountId, subAccountId),
        opts.bin ? isNotNull(docs.archivedAt) : isNull(docs.archivedAt),
        opts.folderId !== undefined ? (opts.folderId === null ? isNull(docs.folderId) : eq(docs.folderId, opts.folderId)) : undefined,
        opts.libraryFolder !== undefined ? (opts.libraryFolder === null ? isNull(docs.libraryFolder) : eq(docs.libraryFolder, opts.libraryFolder)) : undefined,
        q ? or(ilike(docs.title, `%${q}%`), ilike(docs.text, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(desc(docs.updatedAt))
    .limit(Math.min(opts.limit ?? DOC_LIST_LIMIT, DOC_LIST_LIMIT));
  return rows.map(({ text, originalPath, ...r }) => ({ ...r, source: r.source as DocSource, snippet: docSnippet(text), hasOriginal: !!originalPath }));
}
