import { linkOnClientDomain } from "@asr/core/domain-links";
import { resolveDomain } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";

/** The path and query a visit asked for, set by the proxy on app requests (lib/session.ts sends people back to it). */
export const REQUEST_PATH_HEADER = "x-asr-path";

/** Hosts that serve the app itself (everything else may be a client's custom domain). */
export function isAppHost(host: string) {
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app")) return true;
  const configured = (process.env.APP_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const main = (process.env.APP_URL ?? "").replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  return configured.includes(host) || (!!main && host === main);
}

/** The host a request was made to (Vercel passes it on in x-forwarded-host), lower case, without the port. */
export function requestHost(headers: Headers) {
  return (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().split(":")[0]!.toLowerCase();
}

/**
 * True when the request came in on this client account's own verified domain. Only there do pages
 * run the client's tracking code with a real origin: the app's own addresses (including agencies'
 * white-label app domains, which aren't client domains) carry signed-in sessions.
 */
export async function isOwnClientDomain(host: string, subAccountId: string) {
  if (isAppHost(host)) return false;
  const site = await withAnon(getDatabase(), (tx) => resolveDomain(tx, host)).catch(() => null);
  return site?.subAccountId === subAccountId;
}

/**
 * The client account whose verified domain this host is (null on the app's own addresses and unknown hosts).
 * Cached briefly per instance: the domain list rarely changes.
 */
const clientDomainCache = new Map<string, { subAccountId: string | null; expires: number }>();
export async function clientDomainAccount(host: string): Promise<string | null> {
  if (isAppHost(host)) return null;
  const hit = clientDomainCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.subAccountId;
  const site = await withAnon(getDatabase(), (tx) => resolveDomain(tx, host)).catch(() => null);
  if (clientDomainCache.size > 5000) clientDomainCache.clear();
  clientDomainCache.set(host, { subAccountId: site?.subAccountId ?? null, expires: Date.now() + 60_000 });
  return site?.subAccountId ?? null;
}

/**
 * A link to follow from a request: on a client's own domain, app links to that account's pages and to shared paths
 * (the checkout, booking pages) move onto the domain (docs/FUNNELS.md "Checkout on your domain").
 */
export async function linkForRequest(url: string, headers: Headers): Promise<string> {
  const host = requestHost(headers);
  const subAccountId = await clientDomainAccount(host);
  if (!subAccountId) return url;
  return linkOnClientDomain(url, { appOrigin: (process.env.APP_URL ?? "").trim().replace(/\/+$/, "") || null, domainOrigin: `https://${host}`, subAccountId });
}
