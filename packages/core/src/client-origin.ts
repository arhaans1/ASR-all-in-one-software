import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { linkOnClientDomain } from "./domain-links";
import { appOrigin } from "./trigger-links";

/**
 * The address a client account's own audience sees (docs/FUNNELS.md "Links in messages on the client's domain"): every
 * link that goes to the account's contacts (unsubscribe, bookings, invoices and documents, pay links, webinars, review
 * requests, trigger links, forms...) is built on what this file answers, never on the app's address directly. The
 * lookup is app.client_public_hosts: only working domains (verified, with HTTPS) count. Without one, links stay on the
 * app's address (APP_URL). The links' tokens don't depend on the address, so links already sent keep working on both.
 *
 * Links for the team or the agency ("Open the contact", alerts, invitations) stay on the app's address: use appOrigin().
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^[a-z0-9.-]{1,253}$/;

export type ClientOrigins = {
  /** For shared links (/u/…, /l/…, /pay/…, /book/…, /doc/…): the account's domain, else the app's address. */
  links: string | null;
  /** For the account's published pages (https://<domain>/<slug>): its site domain; null: use /p/<account>/<slug> on the app. */
  pages: string | null;
  /** The address without a client domain (the app's). */
  app: string | null;
  /** Whether `links` is one of the account's own working domains. */
  own: boolean;
};

export type ClientOriginOptions = {
  /**
   * Where the visitor (or the team member) was, e.g. the site a booking was made on: kept while it's still one of the
   * account's working domains, or the agency's own app domain when the account has none.
   */
  preferred?: string | null;
  /** The address without a working domain. Default: the app's (APP_URL), else `preferred`. */
  fallback?: string | null;
};

function parse(origin: string | null | undefined): URL | null {
  try {
    const u = new URL((origin ?? "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** Without a client domain: this app where it runs now (a dev server, a preview deployment), else its main address. */
function fallbackOrigin({ preferred, fallback }: ClientOriginOptions): string | null {
  const p = parse(preferred);
  if (p && (p.hostname === "localhost" || p.hostname === "127.0.0.1" || p.hostname.endsWith(".vercel.app"))) return p.origin;
  return fallback?.trim().replace(/\/+$/, "") || appOrigin() || p?.origin || null;
}

/**
 * The addresses for a client account's audience links. In a savepoint: a lookup that fails never stops a message; its
 * links are on the app's address then, which always works.
 */
export async function clientOrigins(tx: UserTx, subAccountId: string, opts: ClientOriginOptions = {}): Promise<ClientOrigins> {
  const none = (): ClientOrigins => ({ links: fallbackOrigin(opts), pages: null, app: fallbackOrigin(opts), own: false });
  if (!UUID.test(subAccountId)) return none();
  try {
    const [r] = await tx.transaction((sp) =>
      sp.execute<{ link_host: string | null; site_host: string | null; agency_host: string | null }>(
        sql`select * from app.client_public_hosts(${subAccountId}::uuid, ${parse(opts.preferred)?.hostname ?? null})`,
      ),
    );
    const on = (h: string | null | undefined) => (h && HOST.test(h) ? `https://${h}` : null);
    const links = on(r?.link_host);
    if (links) return { links, pages: on(r?.site_host), app: fallbackOrigin(opts), own: true };
    const app = on(r?.agency_host) ?? fallbackOrigin(opts);
    return { links: app, pages: null, app, own: false };
  } catch (error) {
    console.error("client domain lookup failed", error instanceof Error ? error.message : "error");
    return none();
  }
}

/** The address for one client account's audience links (clientOrigins().links): its working domain, else the app's. */
export async function clientPublicOrigin(tx: UserTx, subAccountId: string, preferred: string, opts?: Omit<ClientOriginOptions, "preferred">): Promise<string>;
export async function clientPublicOrigin(tx: UserTx, subAccountId: string, preferred?: string | null, opts?: Omit<ClientOriginOptions, "preferred">): Promise<string | null>;
export async function clientPublicOrigin(tx: UserTx, subAccountId: string, preferred?: string | null, opts: Omit<ClientOriginOptions, "preferred"> = {}): Promise<string | null> {
  return (await clientOrigins(tx, subAccountId, { ...opts, preferred })).links;
}

/** The same for a job that sends many messages: each account (and preferred address) is looked up once per run. */
export function clientOriginsForRun(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, fallback?: string | null) {
  const seen = new Map<string, Promise<ClientOrigins>>();
  return (subAccountId: string, preferred?: string | null): Promise<ClientOrigins> => {
    const key = `${subAccountId} ${preferred ?? ""}`;
    let hit = seen.get(key);
    if (!hit) {
      hit = run((tx) => clientOrigins(tx, subAccountId, { preferred, fallback })).catch(() => {
        const app = fallbackOrigin({ preferred, fallback });
        return { links: app, pages: null, app, own: false };
      });
      seen.set(key, hit);
    }
    return hit;
  };
}

/** One of the account's published pages: https://<its domain>/<slug>, else /p/<account>/<slug> on the app's address. */
export const clientPageUrl = (origins: ClientOrigins, subAccountId: string, slug: string) =>
  origins.pages ? `${origins.pages}/${slug}` : `${origins.app ?? ""}/p/${subAccountId}/${slug}`;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A message's text (or HTML) with its links to the app's address moved onto the client's own domain: links the team
 * pasted from the app, or saved earlier in a custom value or a funnel's settings (a checkout, a booking page, one of the
 * account's published pages). Links to the team's side of the app, other accounts' pages and other sites stay.
 */
export function textOnClientDomain(text: string, origins: ClientOrigins, subAccountId: string): string {
  const app = appOrigin();
  if (!origins.own || !origins.links || !app || !text.includes(app)) return text;
  return text.replace(new RegExp(`${escapeRegExp(app)}/[^\\s"'<>()\\[\\]{}|\\\\^\`]*`, "g"), (url) => {
    // "…/pay/123." at the end of a sentence: the full stop isn't part of the link.
    const end = /[.,;:!?*_]+$/.exec(url)?.[0] ?? "";
    const link = end ? url.slice(0, -end.length) : url;
    const path = link.slice(app.length);
    const page = path.startsWith("/p/");
    const domainOrigin = page ? origins.pages : origins.links;
    if (!domainOrigin) return url;
    // Only the address (and a page's path) changes: the rest of the link stays exactly as it was written.
    const bare = path.split(/[?#]/)[0]!;
    const moved = linkOnClientDomain(`${app}${bare}`, { appOrigin: app, domainOrigin, subAccountId });
    return moved === `${app}${bare}` ? url : `${moved}${path.slice(bare.length)}${end}`;
  });
}
