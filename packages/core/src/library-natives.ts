import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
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

/**
 * Where old Docs / Sheets list links (/s/<account>/docs, /sheets) land in the Library: the top-level "Docs and sheets"
 * folder (made when docs moved into the Library, docs/SHEETS.md "In the Library"), else the folder of the newest live
 * doc or sheet, else null (the Library's first tab). Read as the person (RLS).
 */
export async function docsLandingFolder(tx: UserTx, subAccountId: string, kind: "doc" | "sheet"): Promise<string | null> {
  const items = kind === "doc" ? sql`public.docs` : sql`public.sheets`;
  const [row] = await tx.execute<{ id: string | null }>(sql`
    select coalesce(
      (select f.id from public.media_folders f
        where f.sub_account_id = ${subAccountId}::uuid and f.parent_id is null and lower(f.name) like 'docs and sheets%'
        order by lower(f.name) = 'docs and sheets' desc, f.created_at limit 1),
      (select i.folder_id from ${items} i
        where i.sub_account_id = ${subAccountId}::uuid and i.archived_at is null and i.folder_id is not null
        order by i.updated_at desc limit 1)
    ) as id`);
  return row?.id ?? null;
}
