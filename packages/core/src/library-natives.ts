import type { UserTx } from "@asr/db";
import { listDocs } from "./docs-list";
import type { LibraryNative } from "./library-client";
import { listSheets } from "./sheets";

/**
 * The docs and sheets in one Library folder (`null`: in no folder; `undefined`: every folder, for search), or the
 * binned ones of the whole account (`archived`), newest change first. `query` matches the title or the text. Read as
 * the person: without Docs they see none (row-level security).
 */
export async function listLibraryNatives(tx: UserTx, subAccountId: string, opts: { folderId?: string | null; archived?: boolean; query?: string }): Promise<LibraryNative[]> {
  const where = { bin: !!opts.archived, folderId: opts.archived ? undefined : opts.folderId, query: opts.query };
  const docs = await listDocs(tx, subAccountId, where);
  const sheets = await listSheets(tx, subAccountId, where);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return [
    ...docs.map((d) => ({ kind: "doc" as const, id: d.id, title: d.title, snippet: d.snippet, folderId: d.folderId, updatedAt: d.updatedAt.toISOString(), updatedByName: d.updatedByName, archivedAt: iso(d.archivedAt) })),
    ...sheets.map((s) => ({ kind: "sheet" as const, id: s.id, title: s.title, snippet: s.snippet, folderId: s.folderId, updatedAt: s.updatedAt.toISOString(), updatedByName: s.updatedByName, archivedAt: iso(s.archivedAt) })),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
