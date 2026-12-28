import { domains, funnels, funnelSteps, pages, websites, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/** Second-level suffixes where the registrable domain has three labels (e.g. clinic.co.in). */
const TWO_PART_SUFFIXES = new Set(["co.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in", "co.uk", "org.uk", "com.au", "net.au", "co.nz", "com.sg", "com.my", "co.za", "com.br", "ac.in", "edu.in", "gov.in", "res.in", "me.uk", "org.au", "org.nz", "net.nz", "co.jp", "co.id", "co.il", "co.ke", "co.kr", "co.th", "co.ae", "com.ar", "com.bd", "com.co", "com.hk", "com.lk", "com.mx", "com.ng", "com.np", "com.ph", "com.pk", "com.sa", "com.tr", "com.tw", "com.vn"]);

/** Turns what people paste ("https://Offers.DrMehta.com/") into a hostname, or explains the problem. */
export function normalizeHostname(input: string): string {
  let h = input.trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0]!.replace(/:\d+$/, "").replace(/\.$/, "");
  if (!h) throw new UserFacingError("Enter a domain, e.g. offers.yourclinic.com");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")) throw new UserFacingError("Use a domain name, not an IP address.");
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h) || h.length > 253) {
    throw new UserFacingError("That doesn't look like a domain. Use something like offers.yourclinic.com");
  }
  if (h.endsWith(".vercel.app") || h === "localhost" || h.endsWith(".localhost")) throw new UserFacingError("Use your own domain.");
  return h;
}

/** The part you buy from a registrar: drmehta.com from offers.drmehta.com, clinic.co.in from a.clinic.co.in. */
export function registrableDomain(hostname: string): string {
  const labels = hostname.split(".");
  const n = labels.length >= 3 && TWO_PART_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** True for a root domain like yourclinic.com or yourclinic.co.in (as opposed to offers.yourclinic.com). */
export function isApexDomain(hostname: string): boolean {
  return registrableDomain(hostname) === hostname;
}

/** The www. host that goes with a root domain (www.yourclinic.com for yourclinic.com); null for a subdomain. */
export function wwwCompanion(hostname: string): string | null {
  return isApexDomain(hostname) ? `www.${hostname}` : null;
}

/** The root domain a www. host goes with (yourclinic.com for www.yourclinic.com); null for anything else. */
export function apexOfWww(hostname: string): string | null {
  const apex = hostname.startsWith("www.") ? hostname.slice(4) : "";
  return apex.includes(".") && isApexDomain(apex) ? apex : null;
}

/** issuing_ssl: DNS is verified, but the domain doesn't answer over HTTPS with a valid certificate yet. */
export type DomainStatus = "pending" | "issuing_ssl" | "active" | "error";

/** The domain's DNS records are in place, so there's nothing left to add at the registrar (`sslLastError`: only its certificate failed). */
export const domainDnsReady = (status: string, sslLastError?: string | null) => status === "active" || status === "issuing_ssl" || (status === "error" && !!sslLastError);

/** How a domain's certificate attempts are going (domains.ssl_*; docs/FUNNELS.md "Connecting a domain"). */
export type DomainSsl = { attempts: number; lastAttemptAt: Date | null; nextRetryAt: Date | null; /** The raw problem, for us. */ lastError: string | null };

export type DnsRecord = { type: "A" | "CNAME" | "TXT"; name: string; value: string };

/** The DNS records to add at the domain registrar ("name" is relative to the registrable domain). */
export function dnsRecordsFor(hostname: string, extra: DnsRecord[] = []): DnsRecord[] {
  const base: DnsRecord[] = isApexDomain(hostname)
    ? [{ type: "A", name: "@", value: "76.76.21.21" }]
    : [{ type: "CNAME", name: hostname.slice(0, -(registrableDomain(hostname).length + 1)), value: "cname.vercel-dns.com" }];
  return [...base, ...extra];
}

export async function listDomains(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: domains.id,
      hostname: domains.hostname,
      status: domains.status,
      statusDetail: domains.statusDetail,
      verification: domains.verification,
      checkedAt: domains.checkedAt,
      sslAttempts: domains.sslAttempts,
      sslLastAttemptAt: domains.sslLastAttemptAt,
      sslNextRetryAt: domains.sslNextRetryAt,
      sslLastError: domains.sslLastError,
      homePageId: domains.homePageId,
      homePageTitle: pages.title,
      purpose: domains.purpose,
      /** A portal domain's portal (docs/MULTI-PORTAL.md); null for site domains. */
      portalId: domains.portalId,
      createdAt: domains.createdAt,
    })
    .from(domains)
    .leftJoin(pages, eq(pages.id, domains.homePageId))
    .where(eq(domains.subAccountId, subAccountId))
    .orderBy(asc(domains.hostname));
}

export type DomainPageChoice = { id: string; title: string; slug: string; published: boolean; /** A funnel step, or a page of a published website (draft ones hold every loose page: migration 0952). */ used: boolean; /** A step of a published funnel. */ live: boolean };

/** How a page reads in a domain's page dropdowns: "Sign-up page (/masterclass)", "Sign-up page (/masterclass-old · not published · unused)". */
export function domainPageLabel(p: Pick<DomainPageChoice, "title" | "slug" | "published" | "used">): string {
  return `${p.title} (${[`/${p.slug}`, ...(p.published ? [] : ["not published"]), ...(p.used ? [] : ["unused"])].join(" · ")})`;
}

/** Published pages first (live funnels' steps, then other used pages, then unused ones), then unpublished ones the same way; else in the order given. */
export function sortDomainPages<T extends Pick<DomainPageChoice, "published" | "used" | "live">>(list: readonly T[]): T[] {
  const rank = (p: T) => (p.published ? 0 : 3) + (p.live ? 0 : p.used ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/** The account's pages for a domain's "Home page" and "404 page" dropdowns, best choices first, each with its label. */
export async function listDomainPageChoices(tx: UserTx, subAccountId: string): Promise<(DomainPageChoice & { label: string })[]> {
  const steps = await tx
    .select({ pageId: funnelSteps.pageId, status: funnels.status })
    .from(funnelSteps)
    .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), isNotNull(funnelSteps.pageId)));
  const inFunnel = new Set(steps.map((s) => s.pageId));
  const inLiveFunnel = new Set(steps.filter((s) => s.status === "published").map((s) => s.pageId));
  const rows = await tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug, publishedAt: pages.publishedAt, site: websites.status })
    .from(pages)
    .leftJoin(websites, eq(websites.id, pages.websiteId))
    .where(eq(pages.subAccountId, subAccountId))
    .orderBy(desc(pages.updatedAt));
  const list = rows.map((p) => ({ id: p.id, title: p.title, slug: p.slug, published: !!p.publishedAt, used: inFunnel.has(p.id) || p.site === "published", live: inLiveFunnel.has(p.id) }));
  return sortDomainPages(list).map((p) => ({ ...p, label: domainPageLabel(p) }));
}

/** What a domain serves: the account's pages and websites, or its member portal (docs/COURSES.md "Portal domain"). */
export type DomainPurpose = "site" | "portal";

type ListedDomain = Pick<Awaited<ReturnType<typeof listDomains>>[number], "id" | "hostname" | "status" | "homePageId" | "purpose" | "createdAt">;

/** The domains that serve pages and websites: a portal domain only serves the member portal (a page's address there goes to its sign-in). */
export function siteDomains<T extends { purpose: string }>(list: readonly T[]): T[] {
  return list.filter((d) => d.purpose !== "portal");
}

/**
 * The domain to show pages' live addresses on: the one picked for them (`chosenId`, a funnel's domainId) while it's an
 * active site domain, else one whose home page is one of `pageIds` (e.g. a funnel's pages), else the oldest active site
 * domain (then by hostname), in the order of app.page_live_host. Null: none.
 */
export function primarySiteDomain<T extends ListedDomain>(list: readonly T[], pageIds: readonly (string | null | undefined)[] = [], chosenId: string | null = null): T | null {
  const home = (d: T) => (d.homePageId && pageIds.includes(d.homePageId) ? 0 : 1);
  const active = siteDomains(list).filter((d) => d.status === "active");
  const chosen = chosenId ? active.find((d) => d.id === chosenId) : undefined;
  if (chosen) return chosen;
  active.sort((a, b) => home(a) - home(b) || a.createdAt.getTime() - b.createdAt.getTime() || (a.hostname < b.hostname ? -1 : 1));
  return active[0] ?? null;
}

/** A page's live address: on the domain (its home page at /), else on the app's address (/p/<account>/<slug>). */
export function pageLiveUrl(domain: Pick<ListedDomain, "hostname" | "homePageId"> | null, page: { origin: string; subAccountId: string; pageId: string | null; slug: string }): string {
  if (!domain) return `${page.origin}/p/${page.subAccountId}/${page.slug}`;
  return `https://${domain.hostname}/${domain.homePageId && domain.homePageId === page.pageId ? "" : page.slug}`;
}

function rethrow(error: unknown): never {
  if (isUniqueViolation(error)) {
    const e = error as { constraint_name?: string; message?: string; cause?: { constraint_name?: string; message?: string } };
    const name = e?.cause?.constraint_name ?? e?.constraint_name ?? String(e?.cause?.message ?? e?.message ?? "");
    if (name.includes("domains_portal_idx")) throw new UserFacingError("This community already has a portal domain. Remove it first to use another one.");
    throw new UserFacingError("That domain is already connected to an account.");
  }
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins can manage domains.");
  throw error;
}

/** `scope.portalId`: for a portal domain, which of the account's portals it serves (docs/MULTI-PORTAL.md; default its first). */
export async function addDomain(tx: UserTx, scope: { agencyId: string; subAccountId: string; portalId?: string }, input: string, homePageId?: string | null, purpose: DomainPurpose = "site") {
  const hostname = normalizeHostname(input);
  // www.<root domain> opens the root domain (vercel-domains.ts), so another account can't take it over.
  const apex = apexOfWww(hostname);
  const owner = apex ? await resolveDomain(tx, apex) : null;
  if (owner && owner.subAccountId !== scope.subAccountId) throw new UserFacingError("That domain is already connected to an account.");
  try {
    const [row] = await tx
      .insert(domains)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        hostname,
        homePageId: purpose === "portal" ? null : homePageId || null,
        purpose,
        portalId: purpose === "portal" ? (scope.portalId ?? scope.subAccountId) : null,
      })
      .returning({ id: domains.id, hostname: domains.hostname });
    return row!;
  } catch (error) {
    rethrow(error);
  }
}

export async function setDomainHomePage(tx: UserTx, subAccountId: string, domainId: string, pageId: string | null) {
  try {
    await tx
      .update(domains)
      .set({ homePageId: pageId || null })
      .where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
  } catch (error) {
    rethrow(error);
  }
}

export async function setDomainStatus(
  tx: UserTx,
  subAccountId: string,
  domainId: string,
  check: { status: DomainStatus; detail: string | null; records: DnsRecord[]; ssl?: DomainSsl },
) {
  const ssl = check.ssl ?? { attempts: 0, lastAttemptAt: null, nextRetryAt: null, lastError: null };
  await tx
    .update(domains)
    .set({
      status: check.status,
      statusDetail: check.detail?.slice(0, 500) ?? null,
      verification: check.records,
      checkedAt: new Date(),
      sslAttempts: ssl.attempts,
      sslLastAttemptAt: ssl.lastAttemptAt,
      sslNextRetryAt: ssl.nextRetryAt,
      sslLastError: ssl.lastError?.slice(0, 500) ?? null,
      // As app.set_custom_domain_check: connected, waiting for DNS or DNS only just verified, a new problem may be emailed about.
      ...(check.status === "active" || check.status === "pending" ? { sslAlertedAt: null } : { sslAlertedAt: sql`case when ${domains.status} = 'pending' then null else ${domains.sslAlertedAt} end` }),
    })
    .where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)));
}

export async function removeDomain(tx: UserTx, subAccountId: string, domainId: string) {
  const [row] = await tx
    .delete(domains)
    .where(and(eq(domains.subAccountId, subAccountId), eq(domains.id, domainId)))
    .returning({ hostname: domains.hostname });
  return row ?? null;
}

/**
 * For visitors: run with withAnon(). `purpose` "portal": the domain serves one of the account's member portals, `portalId`
 * (docs/MULTI-PORTAL.md; the first portal's id is the account's).
 */
export async function resolveDomain(tx: UserTx, hostname: string): Promise<{ subAccountId: string; homeSlug: string | null; purpose: DomainPurpose; portalId: string | null } | null> {
  const rows = await tx.execute<{ sub_account_id: string; home_slug: string | null; purpose: string | null; portal_id?: string | null }>(sql`select * from app.resolve_domain(${hostname})`);
  const r = rows[0];
  if (!r) return null;
  const portal = r.purpose === "portal";
  return { subAccountId: r.sub_account_id, homeSlug: r.home_slug, purpose: portal ? "portal" : "site", portalId: portal ? (r.portal_id ?? r.sub_account_id) : null };
}

/** Whether any account's domain, or an agency's app domain, is this hostname (yes or no only; signed-in people and withService). */
export async function hostnameInUse(tx: UserTx, hostname: string): Promise<boolean> {
  const rows = await tx.execute<{ r: boolean }>(sql`select app.hostname_in_use(${hostname}) as r`);
  return rows[0]?.r === true;
}

/** For visitors (withAnon): 'html' for a published website page, 'sections' for a built page, null when nothing is live there. */
export async function publishedPageKind(tx: UserTx, subAccountId: string, slug: string): Promise<"html" | "sections" | null> {
  const rows = await tx.execute<{ kind: "html" | "sections" | null }>(sql`select app.published_page_kind(${subAccountId}::uuid, ${slug}) as kind`);
  return rows[0]?.kind ?? null;
}

/**
 * For visitors (withAnon): whether a live page built from sections renders light (it has no "Order form" section,
 * whose checkout the Next.js app renders, and no "Order confirmation" section; docs/FUNNELS.md "Speed"). False for
 * anything else.
 */
export async function publishedPageLight(tx: UserTx, subAccountId: string, slug: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return false;
  const rows = await tx.execute<{ light: boolean }>(
    // Not light: an Order form or Order confirmation section, or a "Buy now" pop-up (an order form; lib/page-lite-document.ts).
    sql`select not (content::jsonb ? 'html') and not jsonb_path_exists(content::jsonb, '$.sections[*] ? (@.type == "checkout" || @.type == "orderConfirmation")') and not jsonb_path_exists(content::jsonb, '$.popups[*] ? (@.productId != null)') as light from app.get_published_page(${subAccountId}::uuid, ${slug})`,
  );
  return rows[0]?.light === true;
}

/** For visitors (withAnon): the current address of a published page that used to live at `slug` (for a 308), or null. */
export async function pageSlugRedirect(tx: UserTx, subAccountId: string, slug: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const rows = await tx.execute<{ slug: string | null }>(sql`select app.page_slug_redirect(${subAccountId}::uuid, ${slug}) as slug`);
  return rows[0]?.slug ?? null;
}

/** For visitors (withAnon): true while the page is in a running split test (each visitor sees their own version). */
export async function pageAbRunning(tx: UserTx, pageId: string): Promise<boolean> {
  const rows = await tx.execute<{ r: boolean }>(sql`select app.page_ab_running(${pageId}::uuid) as r`);
  return rows[0]?.r === true;
}

/** For the tick (withService): the edge cache tags marked since the last tick (migration 0844), removed from the queue. */
export async function claimPublicCacheTags(tx: UserTx, limit = 200): Promise<string[]> {
  const rows = await tx.execute<{ tag: string }>(sql`select * from app.public_cache_claim(${limit}) as tag`);
  return rows.map((r) => r.tag);
}

/**
 * For warming the edge cache (withService): the live addresses of these client accounts' published pages on their
 * verified domains, newest first (migration 0846). A domain's home page is listed at "/". With the app's origin, also the
 * app addresses of built pages in accounts without a domain (0849).
 */
export async function publicWarmUrls(tx: UserTx, subAccountIds: string[], limit = 40, appOrigin?: string): Promise<string[]> {
  const ids = [...new Set(subAccountIds)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return [];
  const rows = await tx.execute<{ hostname: string; slug: string; home: boolean }>(
    sql`select * from app.public_warm_targets(${`{${ids.join(",")}}`}::uuid[], ${limit})`,
  );
  return [...new Set([...rows.map((r) => `https://${r.hostname}/${r.home ? "" : r.slug}`), ...(await appAddressUrls(tx, ids, limit, appOrigin))])];
}

/**
 * Built pages' app addresses (/p/<account>/<slug>) of accounts without their own domain, also edge-cached (migration
 * 0849). Nothing without an app origin, or before the migration is applied (in a savepoint, so the caller's work stays).
 */
async function appAddressUrls(tx: UserTx, ids: string[] | null, limit: number, appOrigin?: string): Promise<string[]> {
  const origin = (appOrigin ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return [];
  const list = ids ? sql`${`{${ids.join(",")}}`}::uuid[]` : sql`null::uuid[]`;
  const rows = await tx
    .transaction((sp) => sp.execute<{ sub_account_id: string; slug: string }>(sql`select * from app.public_warm_app_pages(${list}, ${limit})`))
    .catch(() => [] as { sub_account_id: string; slug: string }[]);
  return rows.map((r) => `${origin}/p/${r.sub_account_id}/${r.slug}`);
}

/** For the tick (withService): true once per new deployment, for whichever instance claims it first (migration 0847). */
export async function claimDeployWarm(tx: UserTx, deployment: string): Promise<boolean> {
  if (!deployment) return false;
  const rows = await tx.execute<{ r: boolean }>(sql`select app.deploy_warm_claim(${deployment}) as r`);
  return rows[0]?.r === true;
}

/** For warming after a deploy (withService): every client account's live addresses, newest first (migration 0847). */
export async function publicWarmAllUrls(tx: UserTx, limit = 500, appOrigin?: string): Promise<string[]> {
  const rows = await tx.execute<{ hostname: string; slug: string; home: boolean }>(sql`select * from app.public_warm_all(${limit})`);
  return [...new Set([...rows.map((r) => `https://${r.hostname}/${r.home ? "" : r.slug}`), ...(await appAddressUrls(tx, null, limit, appOrigin))])];
}
