import { kbArticles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { docContentToHtml } from "./docs";
import { BUILT_IN_KB_FILES } from "./kb-articles.generated";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * The help center (docs/SUPPORT.md "Help center"): articles for agencies, client accounts and the super admin panel,
 * searched with Postgres full text. Everyone signed in reads published agency / account articles; support staff
 * (app.is_support_staff()) read everything and write (row-level security). Built-in articles live in
 * packages/core/kb as Markdown and are compiled into kb-articles.generated.ts (`pnpm kb:build`).
 */
export type KbAudience = "agency" | "account" | "admin";
export const KB_AUDIENCES: readonly KbAudience[] = ["account", "agency", "admin"];
export const KB_AUDIENCE_LABELS: Record<KbAudience, string> = { account: "Client accounts", agency: "Agencies", admin: "Super admin" };

export type KbArticleInput = { slug: string; title: string; summary: string; audience: KbAudience; area: string; position: number; bodyMd: string };
export type KbArticle = KbArticleInput & {
  id: string;
  bodyHtml: string;
  published: boolean;
  edited: boolean;
  updatedAt: Date;
};
export type KbSearchResult = Pick<KbArticle, "id" | "slug" | "title" | "summary" | "audience" | "area" | "position" | "published"> & { snippet: string };

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const AREA = /^[a-z_]{1,40}$/;
export const KB_BODY_MAX = 200_000;

export async function isSupportStaff(tx: UserTx): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.is_support_staff() as ok`);
  return rows[0]?.ok === true;
}

/** What an article's built-in text is, for telling whether staff changed it since it was synced. */
export function kbArticleHash(a: Pick<KbArticleInput, "title" | "summary" | "audience" | "area" | "position" | "bodyMd">): string {
  return createHash("sha256").update(JSON.stringify([a.title, a.summary, a.audience, a.area, a.position, a.bodyMd])).digest("hex");
}

function cleanInput(input: KbArticleInput): KbArticleInput & { bodyHtml: string } {
  const slug = input.slug.trim().toLowerCase();
  if (!SLUG.test(slug) || slug.length > 80) throw new UserFacingError("The address can use lowercase letters, numbers and single dashes (up to 80).");
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) throw new UserFacingError("Give the article a title.");
  if (!KB_AUDIENCES.includes(input.audience)) throw new UserFacingError("Choose who the article is for.");
  const area = input.area.trim().toLowerCase() || "general";
  if (!AREA.test(area)) throw new UserFacingError("The area can use lowercase letters and underscores.");
  if (input.bodyMd.length > KB_BODY_MAX) throw new UserFacingError("That article is too long (over 200,000 characters).");
  const position = Number.isFinite(input.position) ? Math.max(0, Math.min(100_000, Math.round(input.position))) : 1000;
  return { slug, title, summary: input.summary.replace(/\s+/g, " ").trim().slice(0, 500), audience: input.audience, area, position, bodyMd: input.bodyMd, bodyHtml: docContentToHtml(input.bodyMd, "markdown") };
}

function denied(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("Only support staff can change help articles.");
  const e = error as { code?: string; cause?: { code?: string } };
  if ((e?.cause?.code ?? e?.code) === "23505") throw new UserFacingError("Another article already uses that address.");
  throw error;
}

type Row = typeof kbArticles.$inferSelect;
function toArticle(r: Row): KbArticle {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    audience: r.audience as KbAudience,
    area: r.area,
    position: r.position,
    bodyMd: r.bodyMd,
    bodyHtml: r.bodyHtml,
    published: r.published,
    edited: !!r.seedHash && r.seedHash !== kbArticleHash({ ...r, audience: r.audience as KbAudience }),
    updatedAt: r.updatedAt,
  };
}

/**
 * Articles matching a search (title first, then summary, then body), or every article in help-center order without a
 * query. Only what the person may read comes back (drafts and admin articles: support staff only).
 */
export async function searchKbArticles(
  tx: UserTx,
  query: string,
  opts: { audiences?: KbAudience[]; limit?: number; /** Match articles with any of the words (the chat's fallback for long questions). */ anyWord?: boolean } = {},
): Promise<KbSearchResult[]> {
  const q = query.trim().slice(0, 200);
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const audiences = opts.audiences?.length ? opts.audiences : [...KB_AUDIENCES];
  const cols = {
    id: kbArticles.id,
    slug: kbArticles.slug,
    title: kbArticles.title,
    summary: kbArticles.summary,
    audience: kbArticles.audience,
    area: kbArticles.area,
    position: kbArticles.position,
    published: kbArticles.published,
  };
  if (!q) {
    const rows = await tx.select(cols).from(kbArticles).where(inArray(kbArticles.audience, audiences)).orderBy(asc(kbArticles.audience), asc(kbArticles.position), asc(kbArticles.title)).limit(limit);
    if (!rows.length && (await kbIsEmpty(tx))) return searchBuiltIn(await readableAudiences(tx, audiences), "", limit, false);
    return rows.map((r) => ({ ...r, audience: r.audience as KbAudience, snippet: r.summary }));
  }
  const words = q.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (opts.anyWord && !words.length) return [];
  const tsq = opts.anyWord ? sql`to_tsquery('english', ${words.slice(0, 30).join(" | ")})` : sql`websearch_to_tsquery('english', ${q})`;
  // A prefix match on the last word too, so "autom" finds automations while typing.
  const prefix = words.length && !opts.anyWord ? sql`to_tsquery('english', ${words.map((w, i) => (i === words.length - 1 ? `${w}:*` : w)).join(" & ")})` : null;
  const match = prefix ? sql`(${kbArticles.search} @@ ${tsq} or ${kbArticles.search} @@ ${prefix})` : sql`${kbArticles.search} @@ ${tsq}`;
  const both = prefix ? sql`(${tsq} || ${prefix})` : tsq;
  const rank = sql<number>`ts_rank(${kbArticles.search}, ${both})`;
  const rows = await tx
    .select({ ...cols, rank, snippet: sql<string>`ts_headline('english', ${kbArticles.bodyMd}, ${both}, 'MaxFragments=1, MaxWords=28, MinWords=12, StartSel=[[, StopSel=]]')` })
    .from(kbArticles)
    .where(and(inArray(kbArticles.audience, audiences), match))
    .orderBy(desc(rank), asc(kbArticles.position))
    .limit(limit);
  if (!rows.length && (await kbIsEmpty(tx))) return searchBuiltIn(await readableAudiences(tx, audiences), q, limit, !!opts.anyWord);
  return rows.map(({ rank: _rank, snippet, ...r }) => ({ ...r, audience: r.audience as KbAudience, snippet: cleanSnippet(snippet) || r.summary }));
}

/*
 * Until support staff bring the built-in articles in (syncKbArticles), the help center reads them straight from the
 * app, so Help is never empty on a fresh install. As soon as any article is in the table, only the table is used.
 */
async function kbIsEmpty(tx: UserTx): Promise<boolean> {
  const [r] = await tx.execute<{ any: boolean }>(sql`select exists (select 1 from public.kb_articles) as any`);
  return r?.any !== true;
}

/** Super admin articles are for support staff only, as in the table's row-level security. */
async function readableAudiences(tx: UserTx, audiences: KbAudience[]): Promise<KbAudience[]> {
  return audiences.includes("admin") && !(await isSupportStaff(tx)) ? audiences.filter((a) => a !== "admin") : audiences;
}

let builtInCache: KbArticleInput[] | null = null;
function builtIns(): KbArticleInput[] {
  return (builtInCache ??= builtInKbArticles());
}

/** The id a built-in article has before it's synced (it opens by slug). */
export const BUILT_IN_KB_ID_PREFIX = "builtin-";

export function searchBuiltIn(audiences: KbAudience[], query: string, limit: number, anyWord: boolean): KbSearchResult[] {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const scored = builtIns()
    .filter((a) => audiences.includes(a.audience))
    .map((a) => {
      if (!words.length) return { a, score: 0 };
      const title = a.title.toLowerCase();
      const summary = a.summary.toLowerCase();
      const body = a.bodyMd.toLowerCase();
      const hits = words.map((w): number => (title.includes(w) ? 3 : summary.includes(w) ? 2 : body.includes(w) ? 1 : 0));
      const matched = anyWord ? hits.some((h) => h > 0) : hits.every((h) => h > 0);
      return { a, score: matched ? hits.reduce((x, y) => x + y, 0) : -1 };
    })
    .filter((x) => x.score >= 0)
    .sort((x, y) => y.score - x.score || KB_AUDIENCES.indexOf(x.a.audience) - KB_AUDIENCES.indexOf(y.a.audience) || x.a.position - y.a.position || x.a.title.localeCompare(y.a.title));
  return scored.slice(0, limit).map(({ a }) => ({
    id: `${BUILT_IN_KB_ID_PREFIX}${a.slug}`,
    slug: a.slug,
    title: a.title,
    summary: a.summary,
    audience: a.audience,
    area: a.area,
    position: a.position,
    published: true,
    snippet: a.summary,
  }));
}

function builtInArticle(slug: string): KbArticle | null {
  const a = builtIns().find((x) => x.slug === slug);
  if (!a) return null;
  return { ...a, id: `${BUILT_IN_KB_ID_PREFIX}${a.slug}`, bodyHtml: docContentToHtml(a.bodyMd, "markdown"), published: true, edited: false, updatedAt: new Date(0) };
}

/** A headline from Markdown as plain text: markup dropped, [[…]] kept around the matched words. */
function cleanSnippet(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function getKbArticle(tx: UserTx, slug: string): Promise<KbArticle | null> {
  const [row] = await tx.select().from(kbArticles).where(eq(kbArticles.slug, slug.toLowerCase())).limit(1);
  if (row) return toArticle(row);
  if (!(await kbIsEmpty(tx))) return null;
  const a = builtInArticle(slug.toLowerCase());
  return a && (await readableAudiences(tx, [a.audience])).length ? a : null;
}

export async function getKbArticleById(tx: UserTx, id: string): Promise<KbArticle | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await tx.select().from(kbArticles).where(eq(kbArticles.id, id)).limit(1);
  return row ? toArticle(row) : null;
}

/** Support staff: a new article (a draft unless `published`). */
export async function createKbArticle(tx: UserTx, input: KbArticleInput & { published?: boolean }): Promise<KbArticle> {
  const v = cleanInput(input);
  try {
    const [row] = await tx.insert(kbArticles).values({ ...v, published: input.published ?? false }).returning();
    return toArticle(row!);
  } catch (error) {
    denied(error);
  }
}

/** Support staff: changes any of an article's fields. */
export async function updateKbArticle(tx: UserTx, id: string, patch: Partial<KbArticleInput> & { published?: boolean }): Promise<KbArticle> {
  const current = await getKbArticleById(tx, id);
  if (!current) throw new UserFacingError("That article wasn't found.");
  const v = cleanInput({ ...current, ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined)) } as KbArticleInput);
  try {
    const rows = await tx
      .update(kbArticles)
      .set({ ...v, ...(patch.published !== undefined ? { published: patch.published } : {}) })
      .where(eq(kbArticles.id, id))
      .returning();
    if (!rows.length) throw new UserFacingError("Only support staff can change help articles.");
    return toArticle(rows[0]!);
  } catch (error) {
    denied(error);
  }
}

export async function deleteKbArticle(tx: UserTx, id: string): Promise<void> {
  try {
    const rows = await tx.delete(kbArticles).where(eq(kbArticles.id, id)).returning({ id: kbArticles.id });
    if (!rows.length) throw new UserFacingError("That article wasn't found.");
  } catch (error) {
    denied(error);
  }
}

export type KbSyncResult = { added: string[]; updated: string[]; unchanged: number; edited: string[] };

/**
 * Brings the built-in articles in (support staff): new ones are added (published), ones nobody edited since the last
 * sync get the new built-in text, and ones staff edited are left alone (listed in `edited` when the built-in text moved
 * on). Nothing is deleted.
 */
export async function syncKbArticles(tx: UserTx, builtIn: readonly KbArticleInput[]): Promise<KbSyncResult> {
  if (!(await isSupportStaff(tx))) throw new UserFacingError("Only support staff can change help articles.");
  const existing = new Map((await tx.select().from(kbArticles)).map((r) => [r.slug, r]));
  const out: KbSyncResult = { added: [], updated: [], unchanged: 0, edited: [] };
  for (const a of builtIn) {
    const hash = kbArticleHash(a);
    const row = existing.get(a.slug);
    if (!row) {
      const v = cleanInput(a);
      await tx.insert(kbArticles).values({ ...v, published: true, seedHash: hash }).catch(denied);
      out.added.push(a.slug);
    } else if (row.seedHash === hash) {
      out.unchanged++;
    } else if (row.seedHash && row.seedHash === kbArticleHash({ ...row, audience: row.audience as KbAudience })) {
      // Untouched since the last sync: take the new built-in text. Staff's own articles (no seedHash) are kept.
      const v = cleanInput(a);
      await tx.update(kbArticles).set({ ...v, seedHash: hash }).where(eq(kbArticles.id, row.id)).catch(denied);
      out.updated.push(a.slug);
    } else {
      out.edited.push(a.slug);
    }
  }
  return out;
}

/** Built-in article files: front matter (title, summary, area, position) and a Markdown body. */
export function parseKbFile(text: string, audience: KbAudience, slug: string): KbArticleInput {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`kb/${audience}/${slug}.md: missing front matter`);
  const meta = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta.set(kv[1]!, kv[2]!.replace(/^["']|["']$/g, "").trim());
  }
  const title = meta.get("title");
  if (!title) throw new Error(`kb/${audience}/${slug}.md: no title`);
  return { slug, title, summary: meta.get("summary") ?? "", audience, area: meta.get("area") || "general", position: Number(meta.get("position") ?? 1000) || 1000, bodyMd: m[2]!.trim() + "\n" };
}

/**
 * Links between articles are written as /help/<slug>; in the app they open under the person's own account
 * (/s/<id>/help/<slug>, /agency/<id>/help/<slug> or /admin/help/<slug>).
 */
export function kbLinksUnder(html: string, base: string): string {
  return html.replace(/href="\/help(\/[a-z0-9-]*)?"/g, (_, rest: string | undefined) => `href="${base}${rest ?? ""}"`);
}

/** The built-in articles shipped with the app (packages/core/kb). */
export function builtInKbArticles(): KbArticleInput[] {
  return BUILT_IN_KB_FILES.map((f) => parseKbFile(f.text, f.audience, f.slug));
}
