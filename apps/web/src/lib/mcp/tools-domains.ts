import "server-only";
import {
  addDomain,
  canManage,
  visibleModules,
  checkClientDomain,
  connectClientDomain,
  disconnectClientDomain,
  dnsRecordsFor,
  domainDnsReady,
  getFunnel,
  getPage,
  getDomainSiteSettings,
  getRobotsTxt,
  listDomains,
  listRedirects,
  normalizeHostname,
  registrableDomain,
  removeDomain,
  removeRedirect,
  robotsTxt,
  saveRedirect,
  setDomainHomePage,
  setDomainSiteSettings,
  setDomainStatus,
  setRobotsTxt,
  sslJustTried,
  UserFacingError,
  vercelDomainsConfigured,
  wwwCompanion,
  type DnsRecord,
  type WwwSsl,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { usePortal } from "./tools-portals";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can manage domains.";
type Domain = Awaited<ReturnType<typeof listDomains>>[number];

/**
 * Custom domains as tools, like Pages & websites → Domains: add a domain (registered with the host for automatic
 * HTTPS), the exact DNS records to set at the registrar, a DNS and SSL check, and which page or funnel opens at
 * the root. Admin-only with Pages & websites (domains_write is can_manage_sub_account); runs as the person.
 */
export function domainTools(tool: ToolFn, ctx: McpCtx) {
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

  function out(d: Domain, www?: WwwSsl) {
    const records = domainDnsReady(d.status, d.sslLastError) ? [] : dnsRecordsFor(d.hostname, (d.verification as DnsRecord[] | null) ?? []);
    return {
      id: d.id,
      hostname: d.hostname,
      status: d.status,
      detail: d.statusDetail,
      statusDetail: d.statusDetail,
      sslAttempts: d.sslAttempts ?? 0,
      nextRetryAt: d.sslNextRetryAt ?? null,
      checkedAt: d.checkedAt,
      registrableDomain: registrableDomain(d.hostname),
      // "name" is relative to the registrable domain, as registrars ask for it ("@" = the domain itself).
      dnsRecords: records.map((r) => ({ ...r, fqdn: r.name === "@" ? registrableDomain(d.hostname) : `${r.name}.${registrableDomain(d.hostname)}` })),
      dns: domainDnsReady(d.status, d.sslLastError) ? "configured" : "waiting",
      ssl: d.status === "active" ? "active" : "pending",
      // Set up with a root domain; it redirects there once www points to the root domain or cname.vercel-dns.com.
      ...(vercelDomainsConfigured() && wwwCompanion(d.hostname) ? { www: wwwCompanion(d.hostname) } : {}),
      // Only from a check just made: the www. address's own certificate.
      ...(www ? { wwwSsl: { status: www.status, detail: www.detail } } : {}),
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

  async function check(sub: string, d: Domain, forceCertIssue = false) {
    const result = await checkClientDomain(ctx.as, d, { forceCertIssue });
    if (result) await ctx.as((tx) => setDomainStatus(tx, sub, d.id, result));
    return result?.www;
  }

  tool(
    "add_domain",
    "Connect a domain or subdomain (e.g. offers.example.com) to a client account and, optionally, choose the page or funnel that opens at its root. purpose \"portal\" (e.g. learn.example.com) serves a community's member portal (courses and community) at the domain instead of pages: one per community (portal_id, from list_member_portals; the first community when left out), no home page. Returns the exact DNS records to set at the registrar (type, name, value), the status, and the live link. A root domain (example.com) also gets www.example.com, redirecting to it. Idempotent: a domain already in this account is returned (and checked again). Then call verify_domain until status is active.",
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
      const registered = existing ? null : await connectClientDomain(ctx.as, host);
      if (registered) await ctx.as((tx) => setDomainStatus(tx, sub, id, registered));
      else if (existing && existing.status !== "active") await check(sub, existing);
      const d = await ctx.as((tx) => find(tx, sub, { domain_id: id }));
      return { created: !existing, homeSet: home !== undefined, ...out(d) };
    },
  );

  tool(
    "verify_domain",
    "Check a connected domain now: status pending (waiting for DNS), issuing_ssl (DNS is verified, the SSL certificate usually takes 1–5 minutes and is retried automatically), active (DNS and HTTPS both work) or error (statusDetail says in plain words what to fix). Pass force_cert_issue: true to ask for the SSL certificate again at once when a domain is on issuing_ssl or error, e.g. after the DNS was fixed (at most once every 45 seconds; sooner than that it only looks again and replies triedMomentsAgo: true). Returns any DNS records still missing, ssl, statusDetail, sslAttempts, nextRetryAt (the next automatic try) and, for a root domain, wwwSsl (its www. address: active, issuing_ssl or not_pointed).",
    {
      ...subArg,
      domain_id: z.uuid().optional(),
      hostname: z.string().max(253).optional(),
      force_cert_issue: z.boolean().optional().describe("true: ask for the SSL certificate now instead of waiting for the next automatic try"),
    },
    async ({ sub_account_id, domain_id, hostname, force_cert_issue }) => {
      const a = await adminAny(sub_account_id);
      const sub = a.scope.subAccountId;
      const before = await ctx.as((tx) => find(tx, sub, { domain_id, hostname }));
      const www = await check(sub, before, force_cert_issue === true);
      const d = await ctx.as((tx) => find(tx, sub, { domain_id: before.id }));
      // Asked for moments ago: it was only looked at, no second certificate requested.
      return { ...out(d, www), ...(force_cert_issue && d.status !== "active" && sslJustTried(before) ? { triedMomentsAgo: true } : {}) };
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
    "A connected domain's URL redirects (old address → new page or link), its robots.txt, sitemap link, 404 page and favicon. Works for every connected domain: website and funnel domains (purpose site) and community / member portal domains (purpose portal, e.g. community.example.com; redirects only, no sitemap or robots.txt of their own). hiddenByPage marks a redirect that never runs because a published page, or one of the portal's own pages, is at the same address.",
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
          purpose: d.purpose,
          redirects: await listRedirects(tx, sub, d.id),
          robotsTxt: own,
          // A portal's domain has no sitemap or robots.txt of its own.
          robotsTxtServed: d.purpose === "portal" ? null : robotsTxt({ robots: own }, d.hostname),
          sitemapUrl: d.purpose === "portal" ? null : `https://${d.hostname}/sitemap.xml`,
          notFoundPageId: settings?.notFoundPageId ?? null,
          faviconUrl: settings?.faviconUrl ?? null,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "add_redirect",
    "Add or update a URL redirect on any connected domain: a website or funnel domain, or a community / member portal domain (e.g. community.example.com). Sends an old address (/old-offer, or a deep one like /communities/groups/my-group/home) to a path on the same domain (/new-offer, or / for its home page or the community's home) or any https link. New redirects are permanent (301) unless permanent is false (temporary, 302). Capitals and a trailing slash in the visited address don't matter, and the visitor's query string is kept when the target has none. To update one, save the same address again: its target changes, and its type only if permanent is passed. To change the old address itself, add the new one and remove_redirect the old one. hiddenByPage: true in the reply means a live page at that address wins, so the redirect never runs. Starts working within about 5 minutes.",
    {
      ...subArg,
      ...domainRef,
      path: z.string().min(1).max(600).describe("The old address on this domain, e.g. /old-offer or /communities/groups/my-group/home; a full link is cut to its path. Not the domain's root"),
      target: z.string().min(1).max(2000).describe("A path on this domain (/new-offer, or / for its home) or a full https link"),
      permanent: z.boolean().optional().describe("true: 301, the default for a new redirect. false: 302. Left out on an existing redirect: its type stays"),
    },
    async ({ sub_account_id, domain_id, hostname, path, target, permanent }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const d = await find(tx, sub, { domain_id, hostname });
        const r = await saveRedirect(tx, a.scope, { domainId: d.id, path, target, permanent });
        const hiddenByPage = (await listRedirects(tx, sub, d.id)).some((x) => x.id === r.id && x.hiddenByPage);
        return { ...r, from: `https://${d.hostname}${r.path}`, hiddenByPage };
      });
    },
  );

  tool(
    "remove_redirect",
    "Remove a URL redirect from a website, funnel or community / member portal domain (its id from list_redirects).",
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
      await disconnectClientDomain(ctx.as, removed.hostname);
      return { ok: true, removed: removed.hostname };
    },
    { destructive: true },
  );
}
