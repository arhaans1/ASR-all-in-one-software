import { assetFolders, calendars, domains, forms, pages, products, subAccounts, websites, type SiteChrome, type SiteFooter, type SiteNav, type SiteNavItem, type SiteTheme, type UserTx } from "@asr/db";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasPgCode, isForeignKeyViolation, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { getAccountBrandKit } from "./brand-kit";
import { savePageSeoAndCode } from "./funnel-steps";
import { pageFunnelStep } from "./page-funnel-step";
import { copyName, duplicatePage } from "./duplicates";
import { createFolder } from "./folders";
import { createForm } from "./forms";
import { swapIds } from "./funnels";
import { createPage, emptyPage, publishPage, updatePageDetails } from "./pages";
import { reportWindow, type ReportRange } from "./report-window";

/**
 * Websites (docs/FUNNELS.md "Websites"; GHL's websites): a named set of pages (pages.website_id) in folders, with one
 * menu (nav), footer and look shown on every page of the site, optionally on its own domain (whose root opens the
 * site's home page). The menu, footer and look are a draft until publishWebsite copies them to published_chrome,
 * which is what visitors see (getSiteChrome, through app.page_site_chrome). Runs as the signed-in person (RLS:
 * Pages & funnels reads, funnels.edit writes).
 */

export type { SiteChrome, SiteFooter, SiteNav, SiteNavItem, SiteTheme };
type Scope = { agencyId: string; subAccountId: string; userId: string };

const MAX_ITEMS = 30;
const MAX_CHILDREN = 20;

/** A menu link: a page of the account (pageId) or an address: https://, http://, mailto:, tel:, /path or #anchor. */
const hrefSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => /^(https?:\/\/[^\s/?#][^\s]*|mailto:[^\s]+|tel:[+0-9 ()-]+|\/[^\s]*|#[^\s]*)$/i.test(v), "Use a full https:// link, a /path, #section, mailto: or tel:");
const linkTarget = { pageId: z.string().uuid().nullish(), href: hrefSchema.nullish() };
const label = z.string().trim().min(1, "Give the menu item a label").max(60, "Keep menu labels to 60 characters");

const childItem = z.object({ id: z.string().min(1).max(40).optional(), label, ...linkTarget, newTab: z.boolean().optional() });
export const siteNavItemSchema = childItem.extend({ children: z.array(childItem).max(MAX_CHILDREN, `A menu item holds ${MAX_CHILDREN} sub-items at most`).optional() });
export const siteNavSchema = z.object({
  items: z.array(siteNavItemSchema).max(MAX_ITEMS, `A menu holds ${MAX_ITEMS} items at most`).default([]),
  cta: z.object({ label, ...linkTarget }).nullish(),
});
export const siteFooterSchema = z.object({
  text: z.string().trim().max(500).nullish(),
  links: z.array(z.object({ id: z.string().min(1).max(40).optional(), label, ...linkTarget })).max(MAX_ITEMS).optional(),
  showMenu: z.boolean().optional(),
});
export const siteThemeSchema = z.object({
  primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i, "Use a colour like #4f46e5").nullish(),
  style: z.enum(["light", "dark"]).nullish(),
  logoUrl: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, "Use an https:// image link").nullish(),
  font: z.enum(["sans", "serif"]).nullish(),
});
export const websiteNameSchema = z.string().trim().min(1, "Name the website").max(80, "Keep the name to 80 characters");

const withItemIds = <T extends { id?: string }>(x: T) => ({ ...x, id: x.id || randomUUID().slice(0, 8) });
/** Validates a menu and gives every item an id (kept when it has one). */
export function cleanSiteNav(input: unknown): SiteNav {
  const nav = siteNavSchema.parse(input ?? {});
  return {
    items: nav.items.map((i) => ({ ...withItemIds(i), children: (i.children ?? []).map(withItemIds) })) as SiteNavItem[],
    cta: nav.cta ? { label: nav.cta.label, pageId: nav.cta.pageId ?? null, href: nav.cta.href ?? null } : null,
  };
}
export function cleanSiteFooter(input: unknown): SiteFooter {
  const f = siteFooterSchema.parse(input ?? {});
  return { text: f.text ?? null, links: (f.links ?? []).map(withItemIds) as SiteFooter["links"], showMenu: f.showMenu ?? true };
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof UserFacingError || error instanceof z.ZodError) throw error;
    if (isUniqueViolation(error)) {
      const msg = String((error as { cause?: { constraint_name?: string } }).cause?.constraint_name ?? "");
      throw new UserFacingError(msg.includes("domain") ? "That domain is already used by another website." : "There's already a website with that name.");
    }
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit pages can change websites.");
    if (isForeignKeyViolation(error)) throw new UserFacingError("That page, domain or folder isn't in this client account.");
    if (hasPgCode(error, "22023")) {
      const msg = String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "");
      throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    }
    throw error;
  }
}

const tz = (subAccountId: string) => sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;

/** Page views per page over a date range (the account's time zone). */
async function viewsByPage(tx: UserTx, subAccountId: string, pageIds: string[], range: ReportRange = 30): Promise<Map<string, number>> {
  if (!pageIds.length) return new Map();
  const { firstDay, lastDay } = reportWindow(subAccountId, range);
  const rows = await tx.execute<{ page_id: string; views: number }>(sql`
    select page_id, sum(views)::int as views from public.page_visits
    where sub_account_id = ${subAccountId} and page_id in ${sql`(${sql.join(pageIds.map((id) => sql`${id}::uuid`), sql`, `)})`}
      and day >= ${firstDay} and day <= ${lastDay}
    group by page_id`);
  return new Map(rows.map((r) => [r.page_id, Number(r.views)]));
}

export type WebsiteListItem = {
  id: string;
  name: string;
  status: "draft" | "published";
  folderId: string | null;
  domain: string | null;
  domainStatus: string | null;
  homePageId: string | null;
  /** The address "Open live site" opens without a connected domain: the home page's when it is live, else another live page's. */
  homeSlug: string | null;
  pageCount: number;
  liveCount: number;
  unpublishedChanges: number;
  views: number;
  /** Its pages' names and addresses (the list searches them in the browser). */
  pages: { title: string; slug: string }[];
  updatedAt: Date;
};

/** The account's websites with their page counts, domain and views over a date range (30 days when none is given). search matches the name, a page's name or address, or the domain. */
export async function listWebsites(tx: UserTx, subAccountId: string, opts: { search?: string; folderId?: string | null; range?: ReportRange } = {}): Promise<WebsiteListItem[]> {
  const q = opts.search?.trim();
  const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const rows = await tx
    .select({
      id: websites.id,
      name: websites.name,
      status: websites.status,
      folderId: websites.folderId,
      domain: domains.hostname,
      domainStatus: domains.status,
      homePageId: websites.homePageId,
      updatedAt: websites.updatedAt,
    })
    .from(websites)
    .leftJoin(domains, eq(domains.id, websites.domainId))
    .where(
      and(
        eq(websites.subAccountId, subAccountId),
        opts.folderId === undefined ? undefined : opts.folderId === null ? isNull(websites.folderId) : eq(websites.folderId, opts.folderId),
        like
          ? or(
              ilike(websites.name, like),
              ilike(domains.hostname, like),
              sql`exists (select 1 from public.pages p where p.website_id = ${websites.id} and (p.title ilike ${like} or p.slug ilike ${like}))`,
            )
          : undefined,
      ),
    )
    .orderBy(desc(websites.updatedAt));
  if (!rows.length) return [];
  const pageRows = await tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug, websiteId: pages.websiteId, live: sql<boolean>`${pages.publishedContent} is not null`, changed: sql<boolean>`${pages.publishedContent} is not null and ${pages.publishedContent} is distinct from ${pages.content}` })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.websiteId, rows.map((r) => r.id))));
  const views = await viewsByPage(tx, subAccountId, pageRows.map((p) => p.id), opts.range);
  return rows.map((r) => {
    const own = pageRows.filter((p) => p.websiteId === r.id);
    const home = own.find((p) => p.id === r.homePageId);
    return {
      ...r,
      status: r.status as "draft" | "published",
      homeSlug: home?.live ? home.slug : (own.find((p) => p.live)?.slug ?? null),
      pageCount: own.length,
      liveCount: own.filter((p) => p.live).length,
      unpublishedChanges: own.filter((p) => p.changed).length,
      views: own.reduce((s, p) => s + (views.get(p.id) ?? 0), 0),
      pages: own.map((p) => ({ title: p.title, slug: p.slug })),
    };
  });
}

export type WebsitePage = {
  id: string;
  title: string;
  slug: string;
  folderId: string | null;
  isHtml: boolean;
  status: "draft" | "live" | "changed";
  inMenu: boolean;
  isHome: boolean;
  /** The funnel this page is a step of, if any. */
  funnelId: string | null;
  views: number;
  updatedAt: Date;
  /** Search and share details and the page's own code, for the quick-settings drawer. */
  seo: { title: string; description: string; image: string | null; noindex: boolean };
  headCode: string;
  bodyCode: string;
};

export type WebsiteDetail = NonNullable<Awaited<ReturnType<typeof getWebsite>>>;

/** A website with its pages (folder, status, whether it's in the menu, views over 30 days), page folders and domain. */
export async function getWebsite(tx: UserTx, subAccountId: string, websiteId: string) {
  if (!z.string().uuid().safeParse(websiteId).success) return null;
  const [w] = await tx
    .select({
      id: websites.id,
      name: websites.name,
      status: websites.status,
      folderId: websites.folderId,
      domainId: websites.domainId,
      domain: domains.hostname,
      domainStatus: domains.status,
      homePageId: websites.homePageId,
      nav: websites.nav,
      footer: websites.footer,
      theme: websites.theme,
      publishedChrome: websites.publishedChrome,
      publishedAt: websites.publishedAt,
      updatedAt: websites.updatedAt,
    })
    .from(websites)
    .leftJoin(domains, eq(domains.id, websites.domainId))
    .where(and(eq(websites.subAccountId, subAccountId), eq(websites.id, websiteId)));
  if (!w) return null;
  const [rows, folders] = await Promise.all([
    tx
      .select({
        id: pages.id,
        title: pages.title,
        slug: pages.slug,
        folderId: pages.siteFolderId,
        isHtml: sql<boolean>`(${pages.content} ->> 'html') is not null`,
        live: sql<boolean>`${pages.publishedContent} is not null`,
        changed: sql<boolean>`${pages.publishedContent} is distinct from ${pages.content}`,
        funnelId: sql<string | null>`(select s.funnel_id from public.funnel_steps s where s.page_id = ${pages.id} limit 1)`,
        updatedAt: pages.updatedAt,
        seo: sql<Record<string, unknown> | null>`${pages.content} -> 'seo'`,
        headCode: sql<string | null>`${pages.content} ->> 'headCode'`,
        bodyCode: sql<string | null>`${pages.content} ->> 'bodyCode'`,
      })
      .from(pages)
      .where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, websiteId)))
      .orderBy(asc(pages.title)),
    tx
      .select({ id: assetFolders.id, name: assetFolders.name, position: assetFolders.position })
      .from(assetFolders)
      .where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.kind, "page"), eq(assetFolders.websiteId, websiteId)))
      .orderBy(asc(assetFolders.position), asc(assetFolders.name)),
  ]);
  const views = await viewsByPage(tx, subAccountId, rows.map((r) => r.id));
  const nav = (w.nav ?? { items: [], cta: null }) as SiteNav;
  const inMenu = new Set(navPageIds(nav));
  const sitePages: WebsitePage[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    folderId: r.folderId,
    isHtml: r.isHtml,
    status: !r.live ? "draft" : r.changed ? "changed" : "live",
    inMenu: inMenu.has(r.id),
    isHome: r.id === w.homePageId,
    funnelId: r.funnelId,
    views: views.get(r.id) ?? 0,
    updatedAt: r.updatedAt,
    seo: {
      title: String(r.seo?.title ?? ""),
      description: String(r.seo?.description ?? ""),
      image: typeof r.seo?.image === "string" && r.seo.image ? r.seo.image : null,
      noindex: r.seo?.noindex === true,
    },
    headCode: r.headCode ?? "",
    bodyCode: r.bodyCode ?? "",
  }));
  const chromeChanged = w.status === "published" && !sameJson(chromeOf(w.name, w), w.publishedChrome);
  return {
    ...w,
    status: w.status as "draft" | "published",
    nav,
    footer: (w.footer ?? {}) as SiteFooter,
    theme: (w.theme ?? {}) as SiteTheme,
    pages: sitePages,
    folders: folders.map((f) => ({ ...f, count: sitePages.filter((p) => p.folderId === f.id).length })),
    /** The menu, footer or look changed since the site was last published. */
    chromeChanged,
    views: sitePages.reduce((s, p) => s + p.views, 0),
  };
}

/** Every page id the menu links to (top level and sub-items, and the button). */
export function navPageIds(nav: SiteNav): string[] {
  const out: string[] = [];
  for (const i of nav.items ?? []) {
    if (i.pageId) out.push(i.pageId);
    for (const c of i.children ?? []) if (c.pageId) out.push(c.pageId);
  }
  if (nav.cta?.pageId) out.push(nav.cta.pageId);
  return out;
}

/**
 * Equal JSON whatever the key order: jsonb stores an object's keys in its own order, so the published menu read back
 * never matches JSON.stringify of the draft key for key. Keys holding undefined count as missing (as in JSON).
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  const ka = keys(a as object);
  const kb = keys(b as object);
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

const chromeOf = (name: string, w: { nav: unknown; footer: unknown; theme: unknown }): SiteChrome => ({
  name,
  nav: (w.nav ?? { items: [], cta: null }) as SiteNav,
  footer: (w.footer ?? {}) as SiteFooter,
  theme: (w.theme ?? {}) as SiteTheme,
});

async function websiteRow(tx: UserTx, subAccountId: string, websiteId: string) {
  if (!z.string().uuid().safeParse(websiteId).success) throw new UserFacingError("No website with that id in this client account.");
  const [w] = await tx.select().from(websites).where(and(eq(websites.subAccountId, subAccountId), eq(websites.id, websiteId)));
  if (!w) throw new UserFacingError("No website with that id in this client account.");
  return w;
}

async function domainIn(tx: UserTx, subAccountId: string, domainId: string) {
  const [d] = await tx.select({ id: domains.id, hostname: domains.hostname, purpose: domains.purpose }).from(domains).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  if (!d) throw new UserFacingError("That domain isn't connected to this client account (add it under Domains first).");
  if (d.purpose === "portal") throw new UserFacingError(`${d.hostname} opens your member portal, so a website can't use it. Choose another domain.`);
  return d;
}

/** Points the site's domain root at its home page (only when the site has both). */
async function syncDomainHome(tx: UserTx, subAccountId: string, w: { domainId: string | null; homePageId: string | null }) {
  if (w.domainId && w.homePageId) await tx.update(domains).set({ homePageId: w.homePageId }).where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, w.domainId)));
}

/** A new, empty website (draft). Returns its id. */
export async function createWebsite(tx: UserTx, scope: Scope, input: { name: string; domainId?: string | null; folderId?: string | null; theme?: unknown }): Promise<string> {
  const name = websiteNameSchema.parse(input.name);
  const theme = siteThemeSchema.parse(input.theme ?? {});
  return guarded(async () => {
    if (input.domainId) await domainIn(tx, scope.subAccountId, input.domainId);
    const [row] = await tx
      .insert(websites)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name, domainId: input.domainId ?? null, folderId: input.folderId ?? null, theme, footer: { text: `© ${new Date().getFullYear()} ${name.replace(/ website$/i, "")}`, links: [], showMenu: true }, createdBy: scope.userId })
      .returning({ id: websites.id });
    if (!row) throw new UserFacingError("Only people who can edit pages can create websites.");
    return row.id;
  });
}

export const updateWebsiteInput = z.object({
  name: z.string().optional(),
  domainId: z.string().uuid().nullish(),
  homePageId: z.string().uuid().nullish(),
  nav: z.unknown().optional(),
  footer: z.unknown().optional(),
  theme: z.unknown().optional(),
  folderId: z.string().uuid().nullish(),
});

/** Changes a website's name, domain, home page, menu, footer, look or folder (draft; publishWebsite makes menu changes live). */
export async function updateWebsite(tx: UserTx, subAccountId: string, websiteId: string, input: z.input<typeof updateWebsiteInput>) {
  const i = updateWebsiteInput.parse(input);
  return guarded(async () => {
    const w = await websiteRow(tx, subAccountId, websiteId);
    const set: Partial<typeof websites.$inferInsert> = {};
    if (i.name !== undefined) set.name = websiteNameSchema.parse(i.name);
    if (i.domainId !== undefined) {
      if (i.domainId) await domainIn(tx, subAccountId, i.domainId);
      set.domainId = i.domainId ?? null;
    }
    if (i.homePageId !== undefined) {
      if (i.homePageId) {
        const [p] = await tx.select({ websiteId: pages.websiteId }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, i.homePageId)));
        if (!p) throw new UserFacingError("No page with that id in this client account.");
        if (p.websiteId !== websiteId) await tx.update(pages).set({ websiteId }).where(eq(pages.id, i.homePageId));
      }
      set.homePageId = i.homePageId ?? null;
    }
    if (i.nav !== undefined) set.nav = cleanSiteNav(i.nav);
    if (i.footer !== undefined) set.footer = cleanSiteFooter(i.footer);
    if (i.theme !== undefined) set.theme = siteThemeSchema.parse(i.theme ?? {});
    if (i.folderId !== undefined) set.folderId = i.folderId ?? null;
    if (Object.keys(set).length) {
      const rows = await tx.update(websites).set(set).where(and(eq(websites.subAccountId, subAccountId), eq(websites.id, websiteId))).returning({ id: websites.id });
      if (!rows.length) throw new UserFacingError("Only people who can edit pages can change websites.");
    }
    await syncDomainHome(tx, subAccountId, { domainId: set.domainId !== undefined ? set.domainId : w.domainId, homePageId: set.homePageId !== undefined ? set.homePageId : w.homePageId });
  });
}

/**
 * Adds pages to a website (moving them from another site if they were in one), optionally into one of its folders and
 * into the menu (appended at the top level, or under the item `menuParentId`). The first page added becomes the home page.
 */
export async function addPagesToWebsite(tx: UserTx, subAccountId: string, websiteId: string, pageIds: string[], opts: { folderId?: string | null; inMenu?: boolean; menuParentId?: string | null } = {}) {
  const ids = z.array(z.string().uuid()).min(1).max(200).parse(pageIds);
  return guarded(async () => {
    const w = await websiteRow(tx, subAccountId, websiteId);
    // Pages moving from another website leave its menu and home page first.
    const moving = await tx
      .select({ id: pages.id, websiteId: pages.websiteId })
      .from(pages)
      .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, ids)));
    for (const m of moving) if (m.websiteId && m.websiteId !== websiteId) await removePageFromWebsite(tx, subAccountId, m.websiteId, m.id);
    const rows = (
      await tx
        .update(pages)
        .set({ websiteId, siteFolderId: opts.folderId ?? null })
        .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, ids)))
        .returning({ id: pages.id, title: pages.title })
    ).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    if (!rows.length) throw new UserFacingError("No page with that id in this client account.");
    if (!w.homePageId) {
      await tx.update(websites).set({ homePageId: rows[0]!.id }).where(eq(websites.id, websiteId));
      await syncDomainHome(tx, subAccountId, { domainId: w.domainId, homePageId: rows[0]!.id });
    }
    if (opts.inMenu) for (const r of rows) await setPageInMenu(tx, subAccountId, websiteId, r.id, true, { parentItemId: opts.menuParentId ?? null, label: r.title });
    return rows.map((r) => r.id);
  });
}

/** Takes a page out of its website (and its menu); the page itself stays. */
export async function removePageFromWebsite(tx: UserTx, subAccountId: string, websiteId: string, pageId: string) {
  return guarded(async () => {
    await setPageInMenu(tx, subAccountId, websiteId, pageId, false);
    await tx.update(pages).set({ websiteId: null }).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId), eq(pages.websiteId, websiteId)));
    await tx.update(websites).set({ homePageId: null }).where(and(eq(websites.id, websiteId), eq(websites.homePageId, pageId)));
  });
}

/**
 * Deletes several pages for good (All pages and a website's Pages tab). Pages that are a funnel step are skipped (remove
 * them from the funnel first, as with one page); a page in a website leaves its menu and home page first.
 */
export async function deletePages(tx: UserTx, subAccountId: string, pageIds: string[]): Promise<{ deleted: number; skipped: string[] }> {
  const ids = z.array(z.string().uuid()).min(1, "Tick the pages first.").max(200, "Delete up to 200 pages at a time.").parse([...new Set(pageIds)]);
  return guarded(async () => {
    const rows = await tx
      .select({ id: pages.id, title: pages.title, websiteId: pages.websiteId, step: sql<boolean>`exists (select 1 from public.funnel_steps s where s.page_id = public.pages.id)` })
      .from(pages)
      .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, ids)));
    const skipped = rows.filter((r) => r.step).map((r) => r.title);
    const go = rows.filter((r) => !r.step);
    for (const r of go) if (r.websiteId) await removePageFromWebsite(tx, subAccountId, r.websiteId, r.id);
    const gone = go.length
      ? await tx.delete(pages).where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, go.map((r) => r.id)))).returning({ id: pages.id })
      : [];
    if (go.length && !gone.length) throw new UserFacingError("Only people who can edit pages can delete them.");
    return { deleted: gone.length, skipped };
  });
}

/**
 * Takes ticked pages offline (All pages, a website's Pages tab, MCP `unpublish_pages`): their drafts are kept, and
 * publishing again brings them back. Steps of a live funnel are skipped (their titles come back): unpublishing one step
 * would break the funnel's path, so the funnel is unpublished as a whole instead. Pages already offline count as done.
 */
export async function unpublishPages(tx: UserTx, subAccountId: string, pageIds: string[]): Promise<{ unpublished: number; skipped: string[] }> {
  const ids = z.array(z.string().uuid()).min(1, "Tick the pages first.").max(200, "Unpublish up to 200 pages at a time.").parse([...new Set(pageIds)]);
  return guarded(async () => {
    const rows = await tx
      .select({
        id: pages.id,
        title: pages.title,
        live: sql<boolean>`${pages.publishedAt} is not null`,
        liveStep: sql<boolean>`exists (select 1 from public.funnel_steps s join public.funnels f on f.id = s.funnel_id where s.page_id = public.pages.id and f.status = 'published')`,
      })
      .from(pages)
      .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, ids)));
    const skipped = rows.filter((r) => r.live && r.liveStep).map((r) => r.title);
    const go = rows.filter((r) => r.live && !r.liveStep).map((r) => r.id);
    if (!go.length) return { unpublished: 0, skipped };
    const done = await tx
      .update(pages)
      .set({ publishedContent: null, publishedAt: null })
      .where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, go)))
      .returning({ id: pages.id });
    if (!done.length) throw new UserFacingError("Only people who can edit pages can unpublish them.");
    return { unpublished: done.length, skipped };
  });
}

/** Puts a page of the site in a folder of the site (null = top level). */
export async function setPageFolder(tx: UserTx, subAccountId: string, pageId: string, folderId: string | null) {
  return guarded(async () => {
    const [p] = await tx.select({ websiteId: pages.websiteId }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
    if (!p) throw new UserFacingError("No page with that id in this client account.");
    if (!p.websiteId && folderId) throw new UserFacingError("Add the page to a website first: folders belong to a website.");
    await tx.update(pages).set({ siteFolderId: folderId }).where(eq(pages.id, pageId));
  });
}

/**
 * Shows or hides a page in the site's menu (draft). On: added at the end of the menu, or under the item `parentItemId`,
 * unless it's already there. Off: every menu item linking to the page goes (its sub-items move up to the top level).
 */
export async function setPageInMenu(tx: UserTx, subAccountId: string, websiteId: string, pageId: string, on: boolean, opts: { parentItemId?: string | null; label?: string } = {}) {
  const w = await websiteRow(tx, subAccountId, websiteId);
  const nav = cleanSiteNav(w.nav);
  if (on) {
    if (navPageIds(nav).includes(pageId)) return nav;
    const [p] = await tx.select({ title: pages.title }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
    if (!p) throw new UserFacingError("No page with that id in this client account.");
    const item = { id: randomUUID().slice(0, 8), label: (opts.label ?? p.title).slice(0, 60), pageId };
    const parent = opts.parentItemId ? nav.items.find((i) => i.id === opts.parentItemId) : null;
    if (opts.parentItemId && !parent) throw new UserFacingError("That menu item isn't in the menu.");
    if (parent) parent.children = [...(parent.children ?? []), item];
    else nav.items.push({ ...item, children: [] });
  } else {
    const items: SiteNavItem[] = [];
    for (const i of nav.items) {
      const children = (i.children ?? []).filter((c) => c.pageId !== pageId);
      if (i.pageId === pageId) items.push(...children.map((c) => ({ ...c, children: [] })));
      else items.push({ ...i, children });
    }
    nav.items = items;
    if (nav.cta?.pageId === pageId) nav.cta = null;
  }
  await tx.update(websites).set({ nav: cleanSiteNav(nav) }).where(eq(websites.id, websiteId));
  return nav;
}

/**
 * Publishes a website: its menu, footer and look go live on every page of the site, and (unless pages is false) every
 * page of the site with a draft is published too. Returns how many pages were published.
 */
export async function publishWebsite(tx: UserTx, subAccountId: string, websiteId: string, opts: { pages?: boolean } = {}): Promise<{ published: number }> {
  return guarded(async () => {
    const w = await websiteRow(tx, subAccountId, websiteId);
    let published = 0;
    if (opts.pages !== false) {
      const due = await tx
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, websiteId), sql`${pages.publishedContent} is distinct from ${pages.content}`));
      for (const p of due) await publishPage(tx, subAccountId, p.id);
      published = due.length;
    }
    const rows = await tx
      .update(websites)
      .set({ status: "published", publishedChrome: chromeOf(w.name, w), publishedAt: new Date() })
      .where(eq(websites.id, websiteId))
      .returning({ id: websites.id });
    if (!rows.length) throw new UserFacingError("Only people who can edit pages can publish websites.");
    return { published };
  });
}

/** Takes the site's menu and footer off its pages (the pages themselves stay as they are). */
export async function unpublishWebsite(tx: UserTx, subAccountId: string, websiteId: string) {
  return guarded(async () => {
    await websiteRow(tx, subAccountId, websiteId);
    await tx.update(websites).set({ status: "draft", publishedChrome: null, publishedAt: null }).where(eq(websites.id, websiteId));
  });
}

const MAX_COPY_PAGES = 100;

/**
 * A draft copy of a website: "<name> (copy)" with a draft copy of each of its pages ("<address>-copy", via
 * duplicatePage, so tracking code only comes along for people allowed custom code), its page folders, and its menu,
 * footer and look pointing at the copies (links to pages outside the site are kept as they are). No domain, not
 * published; the original's visits, funnel steps and A/B tests stay with the original. Up to 100 pages.
 */
export async function duplicateWebsite(tx: UserTx, scope: Scope, websiteId: string, input: { name?: string } = {}): Promise<{ id: string; name: string; pages: number }> {
  return guarded(async () => {
    const w = await websiteRow(tx, scope.subAccountId, websiteId);
    const sitePages = await tx
      .select({ id: pages.id, folderId: pages.siteFolderId })
      .from(pages)
      .where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.websiteId, websiteId)))
      .orderBy(asc(pages.createdAt));
    if (sitePages.length > MAX_COPY_PAGES) throw new UserFacingError(`A website of more than ${MAX_COPY_PAGES} pages can't be copied in one go.`);
    const names = (await tx.select({ name: websites.name }).from(websites).where(eq(websites.subAccountId, scope.subAccountId))).map((r) => r.name);
    const name = input.name?.trim() ? websiteNameSchema.parse(input.name) : copyName(w.name, names, 80);
    const [row] = await tx
      .insert(websites)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name, folderId: w.folderId, theme: w.theme, createdBy: scope.userId })
      .returning({ id: websites.id });
    if (!row) throw new UserFacingError("Only people who can edit pages can create websites.");
    const folders = await tx
      .select({ id: assetFolders.id, name: assetFolders.name })
      .from(assetFolders)
      .where(and(eq(assetFolders.subAccountId, scope.subAccountId), eq(assetFolders.kind, "page"), eq(assetFolders.websiteId, websiteId)))
      .orderBy(asc(assetFolders.position), asc(assetFolders.name));
    const folderMap = new Map<string, string>();
    for (const f of folders) folderMap.set(f.id, await createFolder(tx, scope, { kind: "page", name: f.name, websiteId: row.id }));
    const pageMap = new Map<string, string>();
    for (const p of sitePages) {
      const copy = await duplicatePage(tx, scope, p.id);
      await tx.update(pages).set({ websiteId: row.id, siteFolderId: p.folderId ? (folderMap.get(p.folderId) ?? null) : null }).where(eq(pages.id, copy.id));
      pageMap.set(p.id, copy.id);
    }
    const remap = <T extends { pageId?: string | null }>(x: T): T => (x.pageId && pageMap.has(x.pageId) ? { ...x, pageId: pageMap.get(x.pageId)! } : x);
    const nav = cleanSiteNav(w.nav);
    const footer = cleanSiteFooter(w.footer);
    await tx
      .update(websites)
      .set({
        nav: { items: nav.items.map((i) => ({ ...remap(i), children: (i.children ?? []).map(remap) })), cta: nav.cta ? remap(nav.cta) : null },
        footer: { ...footer, links: (footer.links ?? []).map(remap) },
        homePageId: w.homePageId ? (pageMap.get(w.homePageId) ?? null) : null,
      })
      .where(eq(websites.id, row.id));
    return { id: row.id, name, pages: pageMap.size };
  });
}

/** What copyWebsiteToAccount left for the person to set up again in the other account. */
export type WebsiteCopyGap = "calendar" | "product" | "outsideLinks" | "customCode";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "Copy to another client account" for a website (like a funnel's, docs/FUNNELS.md "Websites"): a draft copy in another
 * client account of the same agency where the person is an admin with Pages & websites on. It keeps the website's
 * name and page addresses (made unique there), its page folders, menu, footer and look. Forms shown on its pages
 * are copied too (the copies are the target's own); booking calendars and products belong to the first account, so
 * they're cleared and listed in `gaps`, as are menu links to pages outside the site and, without the custom code
 * permission there, page code. Links to the site's own pages point at the copies. No domain, not published.
 */
export async function copyWebsiteToAccount(
  tx: UserTx,
  scope: Scope,
  websiteId: string,
  targetSubAccountId: string,
): Promise<{ id: string; name: string; pages: number; forms: number; gaps: WebsiteCopyGap[] }> {
  if (!z.string().uuid().safeParse(targetSubAccountId).success) throw new UserFacingError("Pick a client account.");
  if (targetSubAccountId === scope.subAccountId) throw new UserFacingError("Pick another client account (Duplicate makes a copy in this one).");
  return guarded(async () => {
    const w = await websiteRow(tx, scope.subAccountId, websiteId);
    const [target] = await tx.select({ agencyId: subAccounts.agencyId }).from(subAccounts).where(and(eq(subAccounts.id, targetSubAccountId), isNull(subAccounts.deletedAt)));
    if (!target || target.agencyId !== scope.agencyId) throw new UserFacingError("You can only copy a website to another client account of the same agency.");
    const [ok] = await tx.execute<{ ok: boolean; code: boolean }>(
      sql`select app.can_manage_sub_account(${targetSubAccountId}::uuid) and app.has_module(${targetSubAccountId}::uuid, 'funnels') as ok, app.can(${targetSubAccountId}::uuid, 'funnels.custom_code') as code`,
    );
    if (!ok?.ok) throw new UserFacingError("You need to be an admin of that client account, with Pages, Funnels & Forms turned on there.");
    const sitePages = await tx
      .select()
      .from(pages)
      .where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.websiteId, websiteId)))
      .orderBy(asc(pages.createdAt));
    if (sitePages.length > MAX_COPY_PAGES) throw new UserFacingError(`A website of more than ${MAX_COPY_PAGES} pages can't be copied in one go.`);
    const to = { ...scope, subAccountId: targetSubAccountId };
    const gaps = new Set<WebsiteCopyGap>();

    const names = (await tx.select({ name: websites.name }).from(websites).where(eq(websites.subAccountId, targetSubAccountId))).map((r) => r.name);
    const name = names.some((n) => n.toLowerCase() === w.name.toLowerCase()) ? copyName(w.name, names, 80) : w.name;
    const [row] = await tx
      .insert(websites)
      .values({ agencyId: scope.agencyId, subAccountId: targetSubAccountId, name, theme: w.theme, createdBy: scope.userId })
      .returning({ id: websites.id });
    if (!row) throw new UserFacingError("Only people who can edit pages there can add websites.");

    // Ids the pages mention: forms are copied; calendars and products stay behind (cleared).
    const ids = new Map<string, string>();
    const mentioned = [...new Set(sitePages.flatMap((p) => JSON.stringify(p.content ?? {}).match(UUID_RE) ?? []).map((x) => x.toLowerCase()))];
    const formRows = mentioned.length ? await tx.select().from(forms).where(and(eq(forms.subAccountId, scope.subAccountId), inArray(forms.id, mentioned))) : [];
    for (const f of formRows) ids.set(f.id, await createForm(tx, to, f.name, { fields: f.fields as never, settings: f.settings as never }));
    const left = mentioned.filter((id) => !ids.has(id));
    if (left.length) {
      const cals = await tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.subAccountId, scope.subAccountId), inArray(calendars.id, left)));
      const prods = await tx.select({ id: products.id }).from(products).where(and(eq(products.subAccountId, scope.subAccountId), inArray(products.id, left)));
      if (cals.length) gaps.add("calendar");
      if (prods.length) gaps.add("product");
      for (const r of [...cals, ...prods]) ids.set(r.id, "");
    }

    const folders = await tx
      .select({ id: assetFolders.id, name: assetFolders.name })
      .from(assetFolders)
      .where(and(eq(assetFolders.subAccountId, scope.subAccountId), eq(assetFolders.kind, "page"), eq(assetFolders.websiteId, websiteId)))
      .orderBy(asc(assetFolders.position), asc(assetFolders.name));
    const folderMap = new Map<string, string>();
    for (const f of folders) folderMap.set(f.id, await createFolder(tx, to, { kind: "page", name: f.name, websiteId: row.id }));

    // Pages: drafts at the same addresses where free ("-2", "-3" when taken).
    const taken = new Set((await tx.select({ slug: pages.slug }).from(pages).where(eq(pages.subAccountId, targetSubAccountId))).map((r) => r.slug));
    const pageMap = new Map<string, string>();
    const slugs = new Map<string, string>();
    const copied: { id: string; content: unknown }[] = [];
    for (const p of sitePages) {
      let slug = p.slug;
      for (let n = 2; taken.has(slug); n++) slug = `${p.slug.slice(0, 60)}-${n}`;
      taken.add(slug);
      const { headCode, bodyCode, ...rest } = (p.content ?? {}) as Record<string, unknown>;
      if (!ok.code && (headCode || bodyCode)) gaps.add("customCode");
      const content = ok.code ? p.content : rest;
      const [c] = await tx
        .insert(pages)
        .values({ agencyId: scope.agencyId, subAccountId: targetSubAccountId, title: p.title, slug, content: emptyPage(p.title), websiteId: row.id, siteFolderId: p.siteFolderId ? (folderMap.get(p.siteFolderId) ?? null) : null, createdBy: scope.userId })
        .returning({ id: pages.id });
      pageMap.set(p.id, c!.id);
      slugs.set(p.slug, slug);
      copied.push({ id: c!.id, content });
    }
    for (const [from, toId] of pageMap) ids.set(from, toId);
    // Links to the site's pages on the app's address follow the copies.
    const paths: [RegExp, string][] = [...slugs].map(([from, slug]) => [new RegExp(`/p/${escapeRe(scope.subAccountId)}/${escapeRe(from)}(?=["?#/\\\\]|$)`, "g"), `/p/${targetSubAccountId}/${slug}`]);
    for (const p of copied) await tx.update(pages).set({ content: swapIds(p.content, ids, paths) as never }).where(eq(pages.id, p.id));
    for (const f of formRows) await tx.update(forms).set({ settings: swapIds(f.settings, ids, paths) }).where(eq(forms.id, ids.get(f.id)!));

    // Menu and footer: links to the copies; links to pages outside the site can't come along.
    const keep = <T extends { pageId?: string | null }>(x: T) => !x.pageId || pageMap.has(x.pageId) || (gaps.add("outsideLinks"), false);
    const remap = <T extends { pageId?: string | null }>(x: T): T => (x.pageId ? { ...x, pageId: pageMap.get(x.pageId)! } : x);
    const nav = cleanSiteNav(w.nav);
    const footer = cleanSiteFooter(w.footer);
    await tx
      .update(websites)
      .set({
        nav: { items: nav.items.filter(keep).map((i) => ({ ...remap(i), children: (i.children ?? []).filter(keep).map(remap) })), cta: nav.cta && keep(nav.cta) ? remap(nav.cta) : null },
        footer: { ...footer, links: (footer.links ?? []).filter(keep).map(remap) },
        homePageId: w.homePageId ? (pageMap.get(w.homePageId) ?? null) : null,
      })
      .where(eq(websites.id, row.id));
    return { id: row.id, name, pages: pageMap.size, forms: formRows.length, gaps: [...gaps] };
  });
}

/** Deletes a website: its pages stay (in no site), its page folders go. */
/**
 * The Websites list's bulk actions on ticked websites: publish each (menu, footer and look, and pages with changes), or
 * delete each (with `pages`, their pages too, except funnel steps). All in the person's one transaction: one refusal
 * undoes the lot. Returns how many websites, and pages published or deleted.
 */
export async function websitesBulk(
  tx: UserTx,
  subAccountId: string,
  websiteIds: string[],
  op: { kind: "publish" } | { kind: "delete"; pages?: boolean },
): Promise<{ websites: number; pages: number; kept: string[] }> {
  const ids = [...new Set(websiteIds)];
  if (ids.length > 100) throw new UserFacingError("Pick at most 100 websites at a time.");
  const r = { websites: 0, pages: 0, kept: [] as string[] };
  for (const id of ids) {
    if (op.kind === "publish") r.pages += (await publishWebsite(tx, subAccountId, id)).published;
    else {
      const d = await deleteWebsite(tx, subAccountId, id, { pages: op.pages });
      r.pages += d.pagesDeleted;
      r.kept.push(...d.kept);
    }
    r.websites++;
  }
  return r;
}

export async function deleteWebsite(tx: UserTx, subAccountId: string, websiteId: string, opts: { pages?: boolean } = {}): Promise<{ pagesDeleted: number; kept: string[] }> {
  return guarded(async () => {
    await websiteRow(tx, subAccountId, websiteId);
    // "Also delete its pages": as Delete on the Pages tab (funnel steps are kept, in no website).
    let r = { deleted: 0, skipped: [] as string[] };
    if (opts.pages) {
      const ids = (await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, websiteId)))).map((p) => p.id);
      for (let i = 0; i < ids.length; i += 200) {
        const part = await deletePages(tx, subAccountId, ids.slice(i, i + 200));
        r = { deleted: r.deleted + part.deleted, skipped: [...r.skipped, ...part.skipped] };
      }
    }
    const rows = await tx.delete(websites).where(and(eq(websites.subAccountId, subAccountId), eq(websites.id, websiteId))).returning({ id: websites.id });
    if (!rows.length) throw new UserFacingError("Only people who can edit pages can delete websites.");
    return { pagesDeleted: r.deleted, kept: r.skipped };
  });
}

/** Which website each page belongs to (for lists): page id → { id, name }. */
export async function pageWebsites(tx: UserTx, subAccountId: string): Promise<Map<string, { id: string; name: string }>> {
  const rows = await tx.select({ pageId: pages.id, id: websites.id, name: websites.name }).from(pages).innerJoin(websites, eq(websites.id, pages.websiteId)).where(eq(pages.subAccountId, subAccountId));
  return new Map(rows.map((r) => [r.pageId, { id: r.id, name: r.name }]));
}

/** Which funnel each page is a step of (for lists): page id → { id, name }. */
/**
 * The funnel each page is a step of (its first, if several), with how many steps the funnel has and the names of those
 * that aren't pages (checkout and link steps), so All pages can say why a funnel of 5 steps lists 4 pages.
 */
export async function pageFunnels(tx: UserTx, subAccountId: string): Promise<Map<string, { id: string; name: string; steps: number; nonPageSteps: string[] }>> {
  const rows = await tx.execute<{ page_id: string; id: string; name: string; steps: number; non_page: string[] | null }>(sql`
    select distinct on (s.page_id) s.page_id, f.id, f.name,
      (select count(*)::int from public.funnel_steps a where a.funnel_id = f.id) as steps,
      (select array_agg(a.name order by a.position) from public.funnel_steps a where a.funnel_id = f.id and a.page_id is null) as non_page
    from public.funnel_steps s join public.funnels f on f.id = s.funnel_id
    where s.sub_account_id = ${subAccountId} and s.page_id is not null order by s.page_id, s.position`);
  return new Map(rows.map((r) => [r.page_id, { id: r.id, name: r.name, steps: Number(r.steps), nonPageSteps: r.non_page ?? [] }]));
}

// ---------------------------------------------------------------------------------------------------------------
// The header and footer on the live site (read by the page renderer).

export type ResolvedLink = { label: string; href: string; newTab: boolean; active: boolean };
export type ResolvedSiteChrome = {
  websiteId: string;
  name: string;
  theme: SiteTheme;
  homeHref: string;
  nav: (ResolvedLink & { children: ResolvedLink[] })[];
  cta: ResolvedLink | null;
  footer: { text: string | null; links: ResolvedLink[]; showMenu: boolean };
};

/**
 * Turns a site's menu and footer into links for one page: menu items linking to pages get that page's current address
 * (`base` + "/" + slug: "" on the client's own domain, "/p/<account>" on the app's address). The home page is "/" on the
 * client's own domain and keeps its own address on the app's (there is no page at "/p/<account>"); items whose page isn't published are left out. `currentPageId` marks the active item.
 */
export function resolveSiteChrome(input: { websiteId: string; homePageId: string | null; chrome: SiteChrome; slugs: Record<string, string> }, opts: { base: string; currentPageId?: string | null }): ResolvedSiteChrome {
  const { chrome, slugs } = input;
  const pageHref = (id: string) => (id === input.homePageId && !opts.base ? "/" : `${opts.base}/${slugs[id]}`);
  const link = (x: { label: string; pageId?: string | null; href?: string | null; newTab?: boolean }): ResolvedLink | null => {
    if (x.pageId) return slugs[x.pageId] ? { label: x.label, href: pageHref(x.pageId), newTab: !!x.newTab, active: x.pageId === opts.currentPageId } : null;
    if (x.href) return { label: x.label, href: x.href, newTab: !!x.newTab, active: false };
    return { label: x.label, href: "#", newTab: false, active: false };
  };
  const nav = (chrome.nav?.items ?? []).flatMap((i) => {
    const l = link(i);
    const children = (i.children ?? []).map(link).filter((c): c is ResolvedLink => !!c);
    // A parent without its own page still shows when it has sub-items (a dropdown heading).
    if (!l) return children.length ? [{ label: i.label, href: "#", newTab: false, active: false, children }] : [];
    return [{ ...l, active: l.active || children.some((c) => c.active), children }];
  });
  return {
    websiteId: input.websiteId,
    name: chrome.name,
    theme: chrome.theme ?? {},
    homeHref: input.homePageId && slugs[input.homePageId] ? pageHref(input.homePageId) : (nav[0]?.href ?? (opts.base && opts.currentPageId && slugs[opts.currentPageId] ? `${opts.base}/${slugs[opts.currentPageId]}` : "/")),
    nav,
    cta: chrome.nav?.cta ? link(chrome.nav.cta) : null,
    footer: {
      text: chrome.footer?.text ?? null,
      links: (chrome.footer?.links ?? []).map(link).filter((c): c is ResolvedLink => !!c),
      showMenu: chrome.footer?.showMenu ?? true,
    },
  };
}

/**
 * The published header menu and footer of the website a published page belongs to, as links for that page, or null
 * (page in no site, or the site isn't published). For visitors: run with withAnon(). `base` is "" on the client's own
 * domain and "/p/<account>" on the app's address.
 */
export async function getSiteChrome(tx: UserTx, pageId: string, opts: { base: string }): Promise<ResolvedSiteChrome | null> {
  if (!z.string().uuid().safeParse(pageId).success) return null;
  const [row] = await tx.execute<{ c: { websiteId: string; homePageId: string | null; chrome: SiteChrome; slugs: Record<string, string> } | null }>(sql`select app.page_site_chrome(${pageId}::uuid) as c`);
  if (!row?.c?.chrome) return null;
  return resolveSiteChrome(row.c, { base: opts.base, currentPageId: pageId });
}

/** The draft header and footer of a page's website, for the editor's preview (as the signed-in person). */
export async function getDraftSiteChrome(tx: UserTx, subAccountId: string, pageId: string, opts: { base: string }): Promise<ResolvedSiteChrome | null> {
  const [p] = await tx.select({ websiteId: pages.websiteId }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!p?.websiteId) return null;
  const [w] = await tx.select().from(websites).where(eq(websites.id, p.websiteId));
  if (!w) return null;
  const all = await tx.select({ id: pages.id, slug: pages.slug }).from(pages).where(eq(pages.subAccountId, subAccountId));
  return resolveSiteChrome({ websiteId: w.id, homePageId: w.homePageId, chrome: chromeOf(w.name, w), slugs: Object.fromEntries(all.map((x) => [x.id, x.slug])) }, { base: opts.base, currentPageId: pageId });
}

/** Pages of the account that are in no website and no funnel (for "Add page" pickers). */
export async function unassignedPages(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), isNull(pages.websiteId), sql`not exists (select 1 from public.funnel_steps s where s.page_id = ${pages.id})`))
    .orderBy(asc(pages.title));
}


// ---------------------------------------------------------------------------------------------------------------
// Website pages: quick actions on the Pages tab (and the MCP tools).

/** A new blank page (brand kit colour and font) in a website, optionally in one of its folders and in its menu. */
export async function createWebsitePage(
  tx: UserTx,
  scope: Scope,
  websiteId: string,
  input: { title: string; slug?: string; folderId?: string | null; inMenu?: boolean; menuParentId?: string | null },
): Promise<{ id: string; slug: string }> {
  return guarded(async () => {
    await websiteRow(tx, scope.subAccountId, websiteId);
    const kit = await getAccountBrandKit(tx, scope.subAccountId);
    const page = await createPage(tx, scope, { title: input.title, slug: input.slug || undefined, content: emptyPage(kit.primaryColor ?? undefined, kit.font) });
    await addPagesToWebsite(tx, scope.subAccountId, websiteId, [page.id], { folderId: input.folderId ?? null, inMenu: input.inMenu ?? true, menuParentId: input.menuParentId ?? null });
    return page;
  });
}

export const pageQuickSettingsInput = z.object({
  title: z.string().optional(),
  slug: z.string().optional(),
  seoTitle: z.string().max(200).optional(),
  seoDescription: z.string().max(500).optional(),
  seoImage: z.string().max(2000).nullable().optional(),
  noindex: z.boolean().optional(),
  headCode: z.string().optional(),
  bodyCode: z.string().optional(),
});

/**
 * A page's quick settings in one save (the gear on a website's page rows, update_page_settings): name, web address
 * (the old one keeps working with a 308), search and share details and the page's own head / body code (needs the
 * custom code permission; unchanged code is left alone). Returns what changed ("name", "address", "seo", "code") and
 * the old address. A funnel step's address is changed on the funnel (so its forms follow).
 */
export async function savePageQuickSettings(tx: UserTx, subAccountId: string, pageId: string, raw: z.input<typeof pageQuickSettingsInput>) {
  const input = pageQuickSettingsInput.parse(raw);
  if (!z.string().uuid().safeParse(pageId).success) throw new UserFacingError("No page with that id in this client account.");
  const [p] = await tx.select({ title: pages.title, slug: pages.slug }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!p) throw new UserFacingError("No page with that id in this client account.");
  const changed: string[] = [];
  const title = input.title !== undefined ? input.title.trim() : p.title;
  const slug = input.slug !== undefined ? input.slug.trim().toLowerCase().replace(/^\/+/, "") : p.slug;
  if (slug !== p.slug) {
    const step = await pageFunnelStep(tx, subAccountId, pageId);
    if (step) throw new UserFacingError(`This page is the "${step.step}" step of the funnel "${step.funnel}": change its address on the funnel's Steps tab so its forms follow.`);
  }
  if (title !== p.title || slug !== p.slug) {
    await updatePageDetails(tx, subAccountId, pageId, { title, slug });
    if (title !== p.title) changed.push("name");
    if (slug !== p.slug) changed.push("address");
  }
  if ([input.seoTitle, input.seoDescription, input.seoImage, input.noindex, input.headCode, input.bodyCode].some((v) => v !== undefined)) {
    changed.push(...(await savePageSeoAndCode(tx, subAccountId, pageId, input)));
  }
  return { changed, previousSlug: changed.includes("address") ? p.slug : null };
}

export type WebsiteStats = {
  days: number;
  views: number;
  visitors: number;
  byDay: { day: string; views: number }[];
  byPage: { pageId: string; title: string; slug: string; views: number; visitors: number }[];
};

/** Views and unique visitors of a website's pages over a date range (the account's time zone), per day and per page. */
export async function websiteStats(tx: UserTx, subAccountId: string, websiteId: string, range: ReportRange = 30): Promise<WebsiteStats> {
  const { days, firstDay, lastDay } = reportWindow(subAccountId, range);
  const sitePages = await tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, websiteId)));
  const empty: WebsiteStats = { days, views: 0, visitors: 0, byDay: [], byPage: [] };
  if (!sitePages.length) return empty;
  const ids = sql`(${sql.join(sitePages.map((p) => sql`${p.id}::uuid`), sql`, `)})`;
  const [perPage, perDay, total] = await Promise.all([
    tx.execute<{ page_id: string; views: number; visitors: number }>(sql`
      select page_id, sum(views)::int as views, count(distinct visitor_id)::int as visitors from public.page_visits
      where sub_account_id = ${subAccountId} and page_id in ${ids} and day >= ${firstDay} and day <= ${lastDay} group by page_id`),
    tx.execute<{ day: string; views: number }>(sql`
      select d::date::text as day, coalesce(sum(v.views), 0)::int as views
      from generate_series(${firstDay}, ${lastDay}, interval '1 day') d
      left join public.page_visits v on v.day = d::date and v.sub_account_id = ${subAccountId} and v.page_id in ${ids}
      group by d order by d`),
    tx.execute<{ visitors: number }>(sql`
      select count(distinct visitor_id)::int as visitors from public.page_visits
      where sub_account_id = ${subAccountId} and page_id in ${ids} and day >= ${firstDay} and day <= ${lastDay}`),
  ]);
  const by = new Map(perPage.map((r) => [r.page_id, r]));
  const byPage = sitePages
    .map((p) => ({ pageId: p.id, title: p.title, slug: p.slug, views: Number(by.get(p.id)?.views ?? 0), visitors: Number(by.get(p.id)?.visitors ?? 0) }))
    .sort((a, b) => b.views - a.views || a.title.localeCompare(b.title));
  return {
    days,
    views: byPage.reduce((s, p) => s + p.views, 0),
    visitors: Number(total[0]?.visitors ?? 0),
    byDay: perDay.map((r) => ({ day: r.day, views: Number(r.views) })),
    byPage,
  };
}
