import { resolveDomain } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";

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
