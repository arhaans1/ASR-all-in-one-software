import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { withCheckoutHandoff } from "./checkout-handoff";
import { CONTACT_LINK_PARAM, contactLinkToken, isAccountPage } from "./contact-links";
import { linkOnClientDomain } from "./domain-links";
import { resolveDomain } from "./domains";
import { THANK_YOU_PARAM } from "./meta-browser";
import { CARRY_FBC_PARAM, CARRY_FBP_PARAM, isValidFbc, isValidFbp, isValidValue, type TrackingValues } from "./tracking";
import { TOUCH_KEYS } from "./tracking-fields";
import { appOrigin } from "./trigger-links";

/**
 * After paying: the funnel's next step (docs/PAYMENTS.md "After paying: the next step"). The provider sends the buyer
 * back to /pay/return, usually on the app's address. From there they go on to the product's thank-you page (or the
 * watch page, the upsell…) on the funnel's own verified domain when it has one, and they stay known there:
 *
 * - `asr_ty`: the signed after-payment reference (the Purchase Pixel event with the server event's id; the watch page),
 * - `asr_c`: the signed contact link (contact-links.ts): forms and booking forms on the next pages fill in the buyer,
 * - the checkout's campaign (utm_*, click ids) and Meta's fbc / fbp (`asr_fbc`, `asr_fbp`: the next domain's tracker
 *   keeps them as its first-party _fbc / _fbp when it has none), so later Pixel / Conversions API events match the
 *   same person and ad.
 *
 * Only the account's own pages get the contact link and the tracking; any other address only gets what it got before.
 * A failed or cancelled payment goes to the product's "payment failed" page the same way (or the built-in one).
 */

const PAGE = /^\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z0-9-]{1,64})\/?$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The verified domain a published page of the account lives on (app.page_live_host, withService); null: none. */
export async function pageLiveHost(tx: UserTx, subAccountId: string, slug: string): Promise<string | null> {
  if (!UUID.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  return hostOf(tx, sql`select app.page_live_host(${subAccountId}::uuid, ${slug}) as h`);
}

const HOST = /^[a-z0-9.-]{1,253}$/;
async function hostOf(tx: UserTx, query: ReturnType<typeof sql>): Promise<string | null> {
  const rows = await tx.transaction((sp) => sp.execute<{ h: string | null }>(query)).catch(() => [] as { h: string | null }[]);
  const h = rows[0]?.h;
  return h && HOST.test(h) ? h : null;
}

/** A funnel's live domain: its first published page's (app.funnel_live_host, the team's own read); null: none. */
export async function funnelLiveHost(tx: UserTx, funnelId: string): Promise<string | null> {
  return UUID.test(funnelId) ? hostOf(tx, sql`select app.funnel_live_host(${funnelId}::uuid) as h`) : null;
}

/** The live domain of the funnel that sells a product (app.product_live_host, withService); null: none. */
export async function productLiveHost(tx: UserTx, subAccountId: string, productId: string): Promise<string | null> {
  return UUID.test(subAccountId) && UUID.test(productId) ? hostOf(tx, sql`select app.product_live_host(${subAccountId}::uuid, ${productId}::uuid) as h`) : null;
}

/**
 * A product's checkout link (docs/FUNNELS.md "Checkout on your domain"): on the funnel's live domain when it has one,
 * so the visitor's id (_asr_vid), Meta's click id (_fbc / _fbp) and the campaign stay on one domain from the first page
 * to the thank-you page; else on `fallback`
 * (the account's own domain: clientOrigins) or the app's address. /pay/<product> works on all. Empty without any.
 */
export function checkoutLinkOn(host: string | null, productId: string, fallback?: string | null): string {
  if (host && HOST.test(host)) return `https://${host}/pay/${productId}`;
  const origin = fallback ?? appOrigin();
  return origin ? `${origin}/pay/${productId}` : "";
}

/** Whether `url` is a product's own checkout link (on the app's address or a domain), which may follow the live domain. */
export function isCheckoutLinkOf(url: string, productId: string): boolean {
  if (!url || !UUID.test(productId)) return false;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.search && !u.hash && u.pathname.replace(/\/$/, "").toLowerCase() === `/pay/${productId.toLowerCase()}`;
  } catch {
    return false;
  }
}

/** Splits an address (relative ones against the app's origin). */
function parse(url: string): { u: URL; relative: boolean } | null {
  const relative = url.startsWith("/") && !url.startsWith("//");
  try {
    const u = new URL(url, appOrigin() ?? "https://app.invalid");
    return u.protocol === "https:" || u.protocol === "http:" ? { u, relative } : null;
  } catch {
    return null;
  }
}
const format = (p: { u: URL; relative: boolean }) => (p.relative ? `${p.u.pathname}${p.u.search}${p.u.hash}` : p.u.toString());

/**
 * A published page of this account on its live domain: its app address (/p/<account>/<slug>, relative or on the app)
 * becomes https://<domain>/<slug>, keeping the query. Anything else, or no domain, comes back unchanged.
 */
export async function onLiveDomain(tx: UserTx, url: string, subAccountId: string): Promise<string> {
  const p = parse(url);
  if (!p) return url;
  const m = PAGE.exec(p.u.pathname);
  if (!m || m[1]!.toLowerCase() !== subAccountId.toLowerCase()) return url;
  const app = appOrigin();
  if (!p.relative && app && p.u.origin !== new URL(app).origin) return url;
  const host = await pageLiveHost(tx, subAccountId, m[2]!.toLowerCase());
  if (!host) return url;
  return linkOnClientDomain(p.u.toString(), { appOrigin: p.u.origin, domainOrigin: `https://${host}`, subAccountId });
}

/** Who paid (or tried to), the product's failed page and the checkout's tracking (app.payment_next_step, withService). */
export type PaymentNextStep = {
  subAccountId: string;
  productId: string | null;
  contactId: string | null;
  status: string;
  failedUrl: string | null;
  tracking: TrackingValues;
};

export async function paymentNextStep(tx: UserTx, kind: "o" | "s", id: string): Promise<PaymentNextStep | null> {
  if (!UUID.test(id)) return null;
  const rows = await tx
    .transaction((sp) =>
      sp.execute<{ r: { sub_account_id: string; product_id: string | null; contact_id: string | null; status: string; failed_url: string | null; tracking: Record<string, unknown> | null } | null }>(
        sql`select app.payment_next_step(${kind}, ${id}::uuid) as r`,
      ),
    )
    .catch(() => []);
  const r = rows[0]?.r;
  if (!r) return null;
  const tracking: TrackingValues = {};
  for (const [k, v] of Object.entries(r.tracking ?? {})) if (typeof v === "string") tracking[k] = v;
  return { subAccountId: r.sub_account_id, productId: r.product_id, contactId: r.contact_id, status: r.status, failedUrl: r.failed_url, tracking };
}

/**
 * The checkout's campaign on the next address: the latest touch (utm_*, click ids; only when the address has none of
 * its own) and Meta's fbc / fbp as asr_fbc / asr_fbp. Invalid values are left out.
 */
export function withCarriedTracking(url: string, tracking: TrackingValues): string {
  const p = parse(url);
  if (!p) return url;
  const q = p.u.searchParams;
  if (!TOUCH_KEYS.some((k) => q.has(k))) for (const k of TOUCH_KEYS) if (isValidValue(tracking[k])) q.set(k, tracking[k]!.trim());
  if (isValidFbc(tracking.fbc) && !q.has(CARRY_FBC_PARAM)) q.set(CARRY_FBC_PARAM, tracking.fbc);
  if (isValidFbp(tracking.fbp) && !q.has(CARRY_FBP_PARAM)) q.set(CARRY_FBP_PARAM, tracking.fbp);
  return format(p);
}

/** Sets one query parameter (relative addresses stay relative; anything unparseable is returned as it is). */
function withParam(url: string, key: string, value: string): string {
  const p = parse(url);
  if (!p) return url;
  p.u.searchParams.set(key, value);
  return format(p);
}

/**
 * Where to send the buyer: `url` on the domain they paid on when it's the account's (`requestDomain`, the host), else on
 * the page's live domain; with the after-payment reference (`thankYou`), and, on the account's own pages, the contact
 * link and the checkout's tracking. withService.
 */
export async function nextStepUrl(
  tx: UserTx,
  url: string,
  step: Pick<PaymentNextStep, "subAccountId" | "contactId" | "tracking">,
  opts: { thankYou?: string | null; requestDomain?: string | null; /** false: the request's domain is a member portal's, which has no pages. */ requestDomainPages?: boolean } = {},
): Promise<string> {
  let out = url;
  if (opts.requestDomain) {
    const p = parse(url);
    const moved = p ? linkOnClientDomain(p.u.toString(), { appOrigin: appOrigin(), domainOrigin: `https://${opts.requestDomain}`, subAccountId: step.subAccountId, pages: opts.requestDomainPages }) : url;
    if (p && moved !== p.u.toString()) out = moved;
  }
  if (out === url) out = await onLiveDomain(tx, url, step.subAccountId);
  // Moved onto the account's domain: it's one of its pages; otherwise ask (relative, the app, or its domains).
  const own = out !== url || (await isAccountPage(tx, out, step.subAccountId));
  if (opts.thankYou) out = withParam(out, THANK_YOU_PARAM, opts.thankYou);
  if (!own) return out;
  if (step.contactId && UUID.test(step.contactId)) out = withParam(out, CONTACT_LINK_PARAM, contactLinkToken(step.contactId, step.subAccountId));
  return withCarriedTracking(out, step.tracking);
}

/** "Try again" after a failed payment: the product's checkout on this address, with the buyer filled in (asr_h). */
export function retryCheckoutUrl(step: Pick<PaymentNextStep, "productId" | "contactId">): string | null {
  if (!step.productId || !UUID.test(step.productId)) return null;
  const path = `/pay/${step.productId}`;
  const filled = withCheckoutHandoff(`https://x.invalid${path}`, step.contactId);
  const u = new URL(filled);
  return `${u.pathname}${u.search}`;
}

/**
 * The watch page's "Book your call" link for a buyer (docs/FUNNELS.md "Paid VSL call booking"): a page of this account
 * at its app address (/p/<account>/<slug>, relative or on the app) opens at /<slug> on the client's domain, and the
 * account's own pages get the buyer's contact link (asr_c), so the booking form fills them in and books the same
 * contact. `ownHosts`: the account's own domains (the page's own host on its domain, its site domains; vslBookLink):
 * a full link there is one of its pages too (on the host the visitor is on, it becomes /<slug> on that host, so it opens
 * in the same tab). Other links come back as they are.
 */
export function vslBookHref(
  href: string | null | undefined,
  opts: { subAccountId: string; clientDomain: boolean; contactId?: string | null; ownHosts?: string[]; host?: string | null },
): string | null {
  if (!href) return null;
  if (href.startsWith("#")) return href;
  const p = parse(href);
  if (!p) return href;
  const app = appOrigin();
  const onApp = p.relative || (!!app && p.u.origin === new URL(app).origin);
  const host = p.u.host.toLowerCase();
  const own = !onApp && p.u.protocol === "https:" && !p.u.port && !p.u.username && !p.u.password && (opts.ownHosts ?? []).some((h) => h.toLowerCase() === host);
  if (!onApp && !own) return href;
  const m = PAGE.exec(p.u.pathname);
  if (m && m[1]!.toLowerCase() !== opts.subAccountId.toLowerCase()) return href;
  if (own) {
    // The visitor is on that host: the same page, as /<slug> (same tab, same site).
    if (opts.clientDomain && opts.host && host === opts.host.toLowerCase()) p.relative = true;
  } else if (m && opts.clientDomain) {
    p.u.pathname = `/${m[2]!.toLowerCase()}`;
    p.relative = true;
  }
  if (opts.contactId && UUID.test(opts.contactId) && (m || p.relative || own)) p.u.searchParams.set(CONTACT_LINK_PARAM, contactLinkToken(opts.contactId, opts.subAccountId));
  return format(p);
}

/**
 * vslBookHref with the account's own hosts looked up (withService or withAnon): the host the page is on when it's the
 * client's domain, and the link's host when it's one of the account's site domains (app.resolve_domain).
 */
export async function vslBookLink(
  tx: UserTx,
  href: string | null | undefined,
  opts: { subAccountId: string; clientDomain: boolean; contactId?: string | null; host?: string | null },
): Promise<string | null> {
  const ownHosts: string[] = [];
  const host = opts.host?.toLowerCase().replace(/:\d+$/, "") ?? null;
  if (opts.clientDomain && host && HOST.test(host)) ownHosts.push(host);
  const p = href && !href.startsWith("#") ? parse(href) : null;
  if (p && !p.relative && p.u.protocol === "https:" && !ownHosts.includes(p.u.host.toLowerCase())) {
    const app = appOrigin();
    if (!app || p.u.origin !== new URL(app).origin) {
      const d = await tx.transaction((sp) => resolveDomain(sp, p.u.hostname)).catch(() => null);
      if (d?.purpose === "site" && d.subAccountId.toLowerCase() === opts.subAccountId.toLowerCase()) ownHosts.push(p.u.host.toLowerCase());
    }
  }
  return vslBookHref(href, { ...opts, host, ownHosts });
}
