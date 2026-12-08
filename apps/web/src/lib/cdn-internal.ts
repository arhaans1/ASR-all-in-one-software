import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The edge-cached copies under /cdn/ are only reached through rewrites for a host they were found on, never asked for
 * directly (the proxy answers 404). The one exception: /cdn/site, which the CDN reaches without the proxy, reads a built
 * page's cached copy from /cdn/page with this header (a key only the server has).
 */
export const CDN_KEY_HEADER = "x-asr-cdn";

export function cdnKey(): string {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) return "";
  return createHmac("sha256", Buffer.from(raw, "base64")).update("cdn-internal").digest("base64url").slice(0, 32);
}

export function isCdnRequest(headers: Headers): boolean {
  const key = cdnKey();
  const got = headers.get(CDN_KEY_HEADER) ?? "";
  return !!key && got.length === key.length && timingSafeEqual(Buffer.from(got), Buffer.from(key));
}

/** A cached copy from /cdn/… on the app's own address (where the server runs). */
export function fetchCdn(path: string): Promise<Response> {
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(origin)) return Promise.reject(new Error("APP_URL is not set"));
  return fetch(`${origin}${path}`, { headers: { [CDN_KEY_HEADER]: cdnKey(), accept: "text/html" }, redirect: "manual", signal: AbortSignal.timeout(15_000), cache: "no-store" });
}

/**
 * Set by the proxy when it sends a visit on a client's verified domain to /site or /p (with the key above, so a browser
 * can't fake it): the client account whose domain it is. Those routes then know they're on the client's own domain
 * without asking the database again (docs/FUNNELS.md "Speed").
 */
export const CLIENT_DOMAIN_HEADER = "x-asr-client-domain";

export function markClientDomain(headers: Headers, subAccountId: string) {
  headers.set(CLIENT_DOMAIN_HEADER, subAccountId);
  headers.set(CDN_KEY_HEADER, cdnKey());
}

/** True only for a visit the proxy marked as on this client account's own domain. */
export function onClientDomain(headers: Headers, subAccountId: string): boolean {
  return headers.get(CLIENT_DOMAIN_HEADER) === subAccountId && isCdnRequest(headers);
}
