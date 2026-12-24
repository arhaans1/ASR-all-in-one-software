import { linkOnClientDomain } from "@asr/core/domain-links";
import { resolveDomain } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";
import { configuredAppHosts, isPagesHost } from "./pages-origin";

/** The path and query a visit asked for, set by the proxy on app requests (lib/session.ts sends people back to it). */
export const REQUEST_PATH_HEADER = "x-asr-path";

/** Hosts that serve the app itself (everything else may be a client's custom domain). */
export function isAppHost(host: string) {
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app")) return true;
  return configuredAppHosts().includes(host);
}

/** The host a request was made to (Vercel passes it on in x-forwarded-host), lower case, without the port. */
export function requestHost(headers: Headers) {
  return (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().split(":")[0]!.toLowerCase();
}

type ClientDomain = { subAccountId: string; /** Whether its published pages open here at /<slug> (a member portal's domain shows the portal instead). */ pages: boolean };

/**
 * The client account whose verified domain this host is (null on the app's own addresses and unknown hosts).
 * Cached briefly per instance: the domain list rarely changes. A lookup that fails isn't remembered.
 */
const clientDomainCache = new Map<string, { domain: ClientDomain | null; expires: number }>();
export async function clientDomain(host: string): Promise<ClientDomain | null> {
  if (isAppHost(host) || isPagesHost(host)) return null;
  const hit = clientDomainCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.domain;
  let site: Awaited<ReturnType<typeof resolveDomain>>;
  try {
    site = await withAnon(getDatabase(), (tx) => resolveDomain(tx, host));
  } catch {
    return null;
  }
  if (clientDomainCache.size > 5000) clientDomainCache.clear();
  const domain = site ? { subAccountId: site.subAccountId, pages: site.purpose !== "portal" } : null;
  clientDomainCache.set(host, { domain, expires: Date.now() + 60_000 });
  return domain;
}

/** Just the account of `clientDomain`. */
export const clientDomainAccount = async (host: string): Promise<string | null> => (await clientDomain(host))?.subAccountId ?? null;

/**
 * A link to follow from a request: on a client's own domain, app links to that account's pages and to shared paths
 * (the checkout, booking pages) move onto the domain (docs/FUNNELS.md "Checkout on your domain").
 */
export async function linkForRequest(url: string, headers: Headers): Promise<string> {
  const host = requestHost(headers);
  const domain = await clientDomain(host);
  if (!domain) return url;
  return linkOnClientDomain(url, { appOrigin: (process.env.APP_URL ?? "").trim().replace(/\/+$/, "") || null, domainOrigin: `https://${host}`, subAccountId: domain.subAccountId, pages: domain.pages });
}
