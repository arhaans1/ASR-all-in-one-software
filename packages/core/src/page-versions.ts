import { pages, pageVersions, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { getPage } from "./pages";
import { diffPages, type PageDiff } from "./page-tree/diff";

export type { PageDiff, DiffPart, ChangedPart } from "./page-tree/diff";

/**
 * Page version history (docs/FUNNELS.md "Version history", GHL's page revisions). Versions are written by the
 * app.page_version trigger whenever a page's draft or published copy changes: the draft as it was before an edit (at
 * most one every 10 minutes), each published copy, and the draft before a restore. The newest 50 per page are kept.
 * Reading and restoring go through RLS like the page itself (the funnels module).
 */

export type PageVersionKind = "save" | "publish" | "restore";

export type PageVersionSummary = {
  id: string;
  kind: PageVersionKind;
  title: string;
  savedAt: Date;
  createdAt: Date;
  by: string | null;
  /** Sections, or "HTML" for a website page. */
  summary: string;
};

function summarise(content: Record<string, unknown>) {
  if (typeof content.html === "string") return `HTML page, ${Math.round(content.html.length / 1000)} KB`;
  const sections = Array.isArray(content.sections) ? (content.sections as { type?: string }[]) : [];
  return sections.length ? `${sections.length} section${sections.length === 1 ? "" : "s"}: ${sections.map((s) => s.type ?? "?").slice(0, 6).join(", ")}${sections.length > 6 ? ", …" : ""}` : "Empty page";
}

/** A page's versions, newest first. */
export async function listPageVersions(tx: UserTx, subAccountId: string, pageId: string): Promise<PageVersionSummary[]> {
  const rows = await tx
    .select({
      id: pageVersions.id,
      kind: pageVersions.kind,
      title: pageVersions.title,
      savedAt: pageVersions.savedAt,
      createdAt: pageVersions.createdAt,
      by: sql<string | null>`coalesce(nullif(${profiles.fullName}, ''), ${profiles.email})`,
      content: pageVersions.content,
    })
    .from(pageVersions)
    .leftJoin(profiles, eq(profiles.id, pageVersions.createdBy))
    .where(and(eq(pageVersions.subAccountId, subAccountId), eq(pageVersions.pageId, pageId)))
    .orderBy(desc(pageVersions.createdAt), desc(pageVersions.id))
    .limit(50);
  return rows.map(({ content, ...r }) => ({ ...r, kind: r.kind as PageVersionKind, summary: summarise(content) }));
}

/** One version with its content (to preview it). */
export async function getPageVersion(tx: UserTx, subAccountId: string, versionId: string) {
  const [v] = await tx.select().from(pageVersions).where(and(eq(pageVersions.subAccountId, subAccountId), eq(pageVersions.id, versionId)));
  return v ?? null;
}

/**
 * Copies a version back into the page's draft (the live page changes only when it's published). The draft it replaces
 * is kept as a "restore" version first, so a restore can be undone. The page's own tracking code isn't touched: it's
 * edited separately (and needs the custom code permission).
 */
export async function restorePageVersion(tx: UserTx, subAccountId: string, pageId: string, versionId: string) {
  const v = await getPageVersion(tx, subAccountId, versionId);
  if (!v || v.pageId !== pageId) throw new UserFacingError("That version no longer exists.");
  await tx.execute(sql`select set_config('app.page_version_force', 'on', true)`);
  try {
    const rows = await tx
      .update(pages)
      .set({
        content: sql`(${JSON.stringify(v.content)}::jsonb - 'headCode' - 'bodyCode') || jsonb_strip_nulls(jsonb_build_object('headCode', ${pages.content} -> 'headCode', 'bodyCode', ${pages.content} -> 'bodyCode'))`,
      })
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)))
      .returning({ id: pages.id });
    if (rows.length === 0) throw new UserFacingError("That page no longer exists.");
  } finally {
    await tx.execute(sql`select set_config('app.page_version_force', '', true)`);
  }
  return { restored: v.id, savedAt: v.savedAt, kind: v.kind as PageVersionKind };
}

/** One side of a comparison: a saved version, the page's current draft or its live (published) copy. */
export type ComparedSide = { ref: string; kind: PageVersionKind | "draft" | "live"; title: string; at: Date | null };

async function versionSide(tx: UserTx, subAccountId: string, pageId: string, ref: string, page: NonNullable<Awaited<ReturnType<typeof getPage>>>) {
  if (ref === "draft") return { side: { ref, kind: "draft" as const, title: page.title, at: page.updatedAt }, content: page.content as unknown };
  if (ref === "live") {
    if (!page.publishedContent) throw new UserFacingError("The page isn't live: there's no published copy to compare.");
    return { side: { ref, kind: "live" as const, title: page.title, at: page.publishedAt ?? null }, content: page.publishedContent as unknown };
  }
  const v = await getPageVersion(tx, subAccountId, ref);
  if (!v || v.pageId !== pageId) throw new UserFacingError("That version no longer exists.");
  const kind = v.kind as PageVersionKind;
  return { side: { ref: v.id, kind, title: v.title, at: kind === "publish" ? v.createdAt : v.savedAt }, content: v.content as unknown };
}

/**
 * What changed between two versions of a page (docs/FUNNELS.md "Version history"): `from` and `to` are version ids,
 * "draft" (the page now) or "live" (its published copy). Read as the person (RLS), like the history itself.
 */
export async function comparePageVersions(tx: UserTx, subAccountId: string, pageId: string, from: string, to: string): Promise<{ from: ComparedSide; to: ComparedSide; diff: PageDiff }> {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  const a = await versionSide(tx, subAccountId, pageId, from, page);
  const b = await versionSide(tx, subAccountId, pageId, to, page);
  return { from: a.side, to: b.side, diff: diffPages(a.content, b.content, { before: a.side.title, after: b.side.title }) };
}
