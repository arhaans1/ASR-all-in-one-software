import "server-only";
import {
  addDomain,
  canManage,
  visibleModules,
  addDomainToVercel,
  checkDomainOnVercel,
  dnsRecordsFor,
  getFunnel,
  getPage,
  getDomainSiteSettings,
  getRobotsTxt,
  listDomains,
  listRedirects,
  normalizeHostname,
  registrableDomain,
  removeDomain,
  removeDomainFromVercel,
  removeRedirect,
  robotsTxt,
  saveRedirect,
  setDomainHomePage,
  setDomainSiteSettings,
  setDomainStatus,
  setRobotsTxt,
  UserFacingError,
  vercelDomainsConfigured,
  type DnsRecord,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { usePortal } from "./tools-portals";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can manage domains.";
type Domain = Awaited<ReturnType<typeof listDomains>>[number];

/** Whether HTTPS answers on the domain (the certificate is issued once DNS points here). */
async function httpsWorks(hostname: string, f: typeof fetch = fetch): Promise<boolean> {
  try {
    await f(`https://${hostname}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Custom domains as tools, like Pages & websites → Domains: add a domain (registered with the host for automatic
 * HTTPS), the exact DNS records to set at the registrar, a DNS and SSL check, and which page or funnel opens at
 * the root. Admin-only with Pages & websites (domains_write is can_manage_sub_account); runs as the person.
 */
export function domainTools(tool: ToolFn, ctx: McpCtx, deps: { https?: (hostname: string) => Promise<boolean> } = {}) {
  const https = deps.https ?? httpsWorks;

  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "funnels", { admin: ADMIN_ONLY });
    return a;
  }

  /**
   * Admins with Pages & websites, or with Courses or Community for the member portal's domain (docs/COURSES.md "Portal
   * domain"): without Pages & websites, RLS shows them only the portal's domain (domains_select_portal).
   */
  async function adminAny(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    const visible = (key: string) => a.features?.[key] !== "locked" && visibleModules(a.level, a.modules ?? []).some((m) => m.key === key);
    if (!visible("funnels") && !visible("courses") && !visible("community")) requireModuleAccess(a, "funnels");
    if (!canManage(a.level)) throw new UserFacingError(ADMIN_ONLY);
    return a;
  }

  async function find(tx: UserTx, sub: string, ref: { domain_id?: string; hostname?: string }) {
    if (!ref.domain_id && !ref.hostname) throw new UserFacingError("Pass domain_id or hostname.");
    const host = ref.hostname ? normalizeHostname(ref.hostname) : null;
    const d = (await listDomains(tx, sub)).find((x) => x.id === ref.domain_id || x.hostname === host);
    if (!d) throw new UserFacingError("That domain isn't connected to this client account (add_domain adds it).");
    return d;
  }

  function out(d: Domain, extra: { ssl?: "active" | "pending" } = {}) {
    const records = d.status === "active" ? [] : dnsRecordsFor(d.hostname, (d.verification as DnsRecord[] | null) ?? []);
    return {
      id: d.id,
      hostname: d.hostname,
      status: d.status,
      detail: d.statusDetail,
      checkedAt: d.checkedAt,
      registrableDomain: registrableDomain(d.hostname),
      // "name" is relative to the registrable domain, as registrars ask for it ("@" = the domain itself).
      dnsRecords: records.map((r) => ({ ...r, fqdn: r.name === "@" ? registrableDomain(d.hostname) : `${r.name}.${registrableDomain(d.hostname)}` })),
      dns: d.status === "active" ? "configured" : "waiting",
      ...(extra.ssl ? { ssl: extra.ssl } : {}),
      purpose: d.purpose,
      ...(d.purpose === "portal" ? { portalId: d.portalId } : { homePageId: d.homePageId, homePage: d.homePageTitle }),
      url: `https://${d.hostname}/`,
      automaticChecks: vercelDomainsConfigured(),
    };
  }

  /** A funnel's root is its first page step. */
  async function homeFor(tx: UserTx, sub: string, page_id?: string | null, funnel_id?: string) {
    if (funnel_id) {
      const f = await getFunnel(tx, sub, funnel_id);
      if (!f) throw new UserFacingError("No funnel with that id in this client account.");
      const first = f.steps.find((s) => s.kind === "page" && s.pageId);
      if (!first?.pageId) throw new UserFacingError("That funnel has no page steps yet.");
      return first.pageId;
    }
    if (page_id) {
      if (!(await getPage(tx, sub, page_id))) throw new UserFacingError("No page with that id in this client account.");
      return page_id;
    }
    return page_id === null ? null : undefined;
  }

  async function check(sub: string, d: Domain) {
    const result = await checkDomainOnVercel(d.hostname);
    // A domain missing from the hosting project (e.g. the host was down when it was added) is added again.
    const final = result?.missing ? await addDomainToVercel(d.hostname) : result;
    if (final) await ctx.as((tx) => setDomainStatus(tx, sub, d.id, final));
  }

  tool(
    "add_domain",
    "Connect a domain or subdomain (e.g. offers.example.com) to a client account and, optionally, choose the page or funnel that opens at its root. purpose \"portal\" (e.g. learn.example.com) serves a community's member portal (courses and community) at the domain instead of pages: one per community (portal_id, from list_member_portals; the first community when left out), no home page. Returns the exact DNS records to set at the registrar (type, name, value), the status, and the live link. Idempotent: a domain already in this account is returned (and checked again). Then call verify_domain until status is active.",
    {
      ...subArg,
      hostname: z.string().min(3).max(253),
      home_page_id: z.uuid().optional(),
      funnel_id: z.uuid().optional().describe("Open this funnel's first page at the root"),
      purpose: z.enum(["site", "portal"]).optional().describe("site (default): published pages. portal: the member portal at the domain's root"),
      portal_id: z.uuid().optional().describe("With purpose portal: which community's portal (list_member_portals); the first one when left out"),
    },
    async ({ sub_account_id, hostname, home_page_id, funnel_id, purpose = "site", portal_id }) => {
      const a = purpose === "portal" ? await adminAny(sub_account_id) : await admin(sub_account_id);
      if (purpose !== "portal" && portal_id) throw new UserFacingError("portal_id goes with purpose portal.");
      if (purpose === "portal" && (home_page_id || funnel_id)) throw new UserFacingError("A portal domain opens the member portal: leave out home_page_id and funnel_id.");
      const sub = a.scope.subAccountId;
      const host = normalizeHostname(hostname);
      const { existing, id, home } = await ctx.as(async (tx) => {
        const home = purpose === "portal" ? undefined : await homeFor(tx, sub, home_page_id, funnel_id);
        const existing = (await listDomains(tx, sub)).find((d) => d.hostname === host);
        if (existing) {
          if (existing.purpose !== purpose) throw new UserFacingError(`${host} is already connected here as a ${existing.purpose === "portal" ? "portal" : "pages"} domain. Remove it first to use it for ${purpose === "portal" ? "the portal" : "pages"}.`);
          if (home !== undefined && home !== existing.homePageId) await setDomainHomePage(tx, sub, existing.id, home);
          return { existing, id: existing.id, home };
        }
        const portalId = purpose === "portal" ? await usePortal(tx, sub, portal_id) : undefined;
        return { existing: null, id: (await addDomain(tx, { ...a.scope, portalId }, host, home ?? null, purpose)).id, home };
      });
      // Register with the host for automatic HTTPS, outside the database transaction (as the app does).
      const registered = existing ? null : await addDomainToVercel(host);
      if (registered) await ctx.as((tx) => setDomainStatus(tx, sub, id, registered));
      else if (existing && existing.status !== "active") await check(sub, existing);
      const d = await ctx.as((tx) => find(tx, sub, { domain_id: id }));
      return { created: !existing, homeSet: home !== undefined, ...out(d) };
    },
  );

  tool(
    "verify_domain",
    "Check a connected domain now: whether its DNS records are in place (status active) and whether HTTPS works yet (ssl). Returns any DNS records still missing.",
    { ...subArg, domain_id: z.uuid().optional(), hostname: z.string().max(253).optional() },
    async ({ sub_account_id, domain_id, hostname }) => {
      const a = await adminAny(sub_account_id);
      const sub = a.scope.subAccountId;
      const before = await ctx.as((tx) => find(tx, sub, { domain_id, hostname }));
      await check(sub, before);
      const d = await ctx.as((tx) => find(tx, sub, { domain_id: before.id }));
      return out(d, { ssl: d.status === "active" && (await https(d.hostname)) ? "active" : "pending" });
    },
  );

  tool(
    "attach_domain",
    "Choose what opens at a connected domain's root: a page (website home page) or a funnel (its first page). Pass null as home_page_id to clear it. Other published pages open at https://<domain>/<slug>.",
    { ...subArg, domain_id: z.uuid().optional(), hostname: z.string().max(253).optional(), home_page_id: z.uuid().nullable().optional(), funnel_id: z.uuid().optional() },
    async ({ sub_account_id, domain_id, hostname, home_page_id, funnel_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        const home = await homeFor(tx, sub, home_page_id, funnel_id);
        if (home === undefined) throw new UserFacingError("Pass home_page_id (or null to clear it) or funnel_id.");
        await setDomainHomePage(tx, sub, d.id, home);
        return out(await find(tx, sub, { domain_id: d.id }));
      });
    },
  );

  tool(
    "list_domains",
    "A client account's connected domains with their status, DNS records still needed, purpose (site: pages; portal: the member portal) and home page.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const sees = (key: string) => a.features?.[key] !== "locked" && visibleModules(a.level, a.modules ?? []).some((m) => m.key === key);
      // Without Pages & websites, admins with Courses or Community see the portal's domain (RLS).
      if (!sees("funnels") && !(canManage(a.level) && (sees("courses") || sees("community")))) requireModuleAccess(a, "funnels");
      return (await ctx.as((tx) => listDomains(tx, a.scope.subAccountId))).map((d) => out(d));
    },
    { readOnly: true },
  );

  // Redirects, robots.txt and the sitemap (docs/FUNNELS.md "Sitemap, robots.txt and redirects").
  const domainRef = { domain_id: z.uuid().optional(), hostname: z.string().max(253).optional() };

  tool(
    "list_redirects",
    "A connected domain's URL redirects (old address → new page or link), its robots.txt, sitemap link, 404 page and favicon. hiddenByPage marks a redirect that a published page at the same address overrides.",
    { ...subArg, ...domainRef },
    async ({ sub_account_id, domain_id, hostname }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        const settings = await getDomainSiteSettings(tx, sub, d.id);
        const own = settings?.robotsTxt ?? null;
        return {
          domainId: d.id,
          hostname: d.hostname,
          redirects: await listRedirects(tx, sub, d.id),
          robotsTxt: own,
          robotsTxtServed: robotsTxt({ robots: own }, d.hostname),
          sitemapUrl: `https://${d.hostname}/sitemap.xml`,
          notFoundPageId: settings?.notFoundPageId ?? null,
          faviconUrl: settings?.faviconUrl ?? null,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "add_redirect",
    "Redirect an old address on a connected domain (e.g. /old-offer) to a new path on the same domain (/new-offer) or any https link. Permanent (301) by default; permanent: false makes it temporary (302). The visitor's query string is kept when the target has none. Saving the same address again changes its target.",
    {
      ...subArg,
      ...domainRef,
      path: z.string().min(1).max(600).describe("The old address, e.g. /old-offer"),
      target: z.string().min(1).max(2000).describe("A path on this domain (/new-offer) or a full https link"),
      permanent: z.boolean().optional(),
    },
    async ({ sub_account_id, domain_id, hostname, path, target, permanent }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        const r = await saveRedirect(tx, a.scope, { domainId: d.id, path, target, permanent });
        return { ...r, from: `https://${d.hostname}${r.path}` };
      });
    },
  );

  tool(
    "remove_redirect",
    "Remove a URL redirect (its id from list_redirects).",
    { ...subArg, redirect_id: z.uuid() },
    async ({ sub_account_id, redirect_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => removeRedirect(tx, a.scope.subAccountId, redirect_id));
      return { removed: true };
    },
    { destructive: true },
  );

  tool(
    "set_robots_txt",
    "Set a connected domain's robots.txt (what search engines may crawl). Empty text goes back to the default, which allows everything. A Sitemap line is added when the text has none.",
    { ...subArg, ...domainRef, robots_txt: z.string().max(10000) },
    async ({ sub_account_id, domain_id, hostname, robots_txt }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        await setRobotsTxt(tx, sub, d.id, robots_txt);
        const own = await getRobotsTxt(tx, sub, d.id);
        return { hostname: d.hostname, robotsTxt: own, robotsTxtServed: robotsTxt({ robots: own }, d.hostname), url: `https://${d.hostname}/robots.txt` };
      });
    },
  );

  tool(
    "set_site_settings",
    "A connected domain's 404 page (one of the account's pages, shown at addresses with nothing on them, still with status 404; null = the standard page) and favicon (an https image link, e.g. from upload_media; null removes it). Omitted fields are kept.",
    { ...subArg, ...domainRef, not_found_page_id: z.uuid().nullable().optional(), favicon_url: z.string().max(1000).nullable().optional() },
    async ({ sub_account_id, domain_id, hostname, not_found_page_id, favicon_url }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        await setDomainSiteSettings(tx, sub, d.id, { notFoundPageId: not_found_page_id, faviconUrl: favicon_url });
        const s = await getDomainSiteSettings(tx, sub, d.id);
        return { hostname: d.hostname, notFoundPageId: s?.notFoundPageId ?? null, faviconUrl: s?.faviconUrl ?? null };
      });
    },
  );

  tool(
    "remove_domain",
    "Disconnect a domain from a client account (admins): its pages stop opening at that address (they stay at their app links), and its redirects, robots.txt and site settings go with it. Only when the user clearly asks.",
    { ...subArg, domain_id: z.uuid().optional(), hostname: z.string().max(253).optional() },
    async ({ sub_account_id, domain_id, hostname }) => {
      const a = await adminAny(sub_account_id);
      const sub = a.scope.subAccountId;
      const removed = await ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        return removeDomain(tx, sub, d.id);
      });
      if (!removed) throw new UserFacingError("Your role doesn't allow removing this domain.");
      // Released at the host after the database change (as the app does).
      await removeDomainFromVercel(removed.hostname);
      return { ok: true, removed: removed.hostname };
    },
    { destructive: true },
  );
}
