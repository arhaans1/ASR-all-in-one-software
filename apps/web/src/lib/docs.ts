import { visibleModules, type SubAccountAccess } from "@asr/core";

/** What a person may do with docs in a client account (the database's docs.* rules decide for real). */
export function docAccess(ctx: Pick<SubAccountAccess, "level" | "permissions">) {
  const all = ctx.level === "platform_admin";
  const has = (key: string) => all || ctx.permissions.includes(key);
  return { view: has("docs.view"), edit: has("docs.view") && has("docs.edit"), delete: has("docs.view") && has("docs.delete") };
}

/**
 * Docs and sheets in the Library (docs/SHEETS.md "In the Library"): what the person may do there, or null when Docs
 * isn't open to them in this account (the module is hidden or locked by the plan, or they have no docs.view).
 */
export function libraryDocAccess(ctx: Pick<SubAccountAccess, "level" | "permissions" | "modules" | "features">) {
  if (ctx.features.docs === "locked" || ctx.features.docs === "hidden") return null;
  if (!visibleModules(ctx.level, ctx.modules).some((m) => m.key === "docs")) return null;
  const can = docAccess(ctx);
  return can.view ? can : null;
}

/**
 * Where the old Docs and Sheets lists went: the Library, which lists docs and sheets in their folders (docs/SHEETS.md
 * "In the Library"). The search and the bin carry over (`?q=`, `?bin=1` → Archived); otherwise it opens `folderId`
 * (the "Docs and sheets" folder, `docsLandingFolder`), not the Library's first tab.
 */
export function libraryListRedirect(subAccountId: string, sp: { q?: string; bin?: string }, folderId: string | null = null) {
  const params = new URLSearchParams();
  const q = (sp.q ?? "").trim().slice(0, 100);
  if (sp.bin === "1") params.set("archived", "1");
  else if (q) params.set("q", q);
  else if (folderId) params.set("f", folderId);
  const qs = params.toString();
  return `/s/${subAccountId}/media${qs ? `?${qs}` : ""}`;
}

/**
 * The editor's back link: the doc's or sheet's Library folder (Archived when binned) for people who use the Library,
 * else the Docs list.
 */
export function editorBackLink(subAccountId: string, item: { kind: "doc" | "sheet"; folderId: string | null; archivedAt: Date | null }, library: boolean) {
  if (library) {
    const media = `/s/${subAccountId}/media`;
    if (item.archivedAt) return { href: `${media}?archived=1`, label: "Archived" };
    return { href: `${media}?f=${item.folderId ?? "unfiled"}`, label: "Library" };
  }
  const base = `/s/${subAccountId}/${item.kind === "doc" ? "docs" : "sheets"}`;
  return item.archivedAt ? { href: `${base}?bin=1`, label: "Bin" } : { href: base, label: item.kind === "doc" ? "Docs" : "Sheets" };
}
