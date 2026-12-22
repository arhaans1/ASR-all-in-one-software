/**
 * The isolated pages host (docs/FUNNELS.md "The pages host"): the origin custom HTML from the app's own addresses runs on,
 * so it can have a real origin (Vimeo and YouTube players need one) without ever being near the app's cookies.
 *
 * PUBLIC_PAGES_ORIGIN, e.g. https://pages.asrcdn.com. Not set, or not safe to use: null, and custom HTML keeps the opaque
 * sandbox. Safe means its own site: not one of the app's hosts, nor a sibling or parent of one (they could share cookies).
 * No server imports: the browser checks it too (lib/embed-frame).
 */
const isLocal = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1";

/** "crm.example.com" → "example.com"; two labels or fewer stay whole; one label (localhost) has no site to share. */
function siteOf(host: string): string | null {
  const labels = host.split(".");
  return labels.length < 2 ? null : labels.length === 2 ? host : labels.slice(1).join(".");
}
const under = (host: string, site: string | null) => !!site && (host === site || host.endsWith(`.${site}`));

export function parsePagesOrigin(value: string | undefined, appHosts: string[]): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocal(host))) return null;
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app")) return null; // always the app
  if (appHosts.some((app) => app === host || under(host, siteOf(app)) || under(app, siteOf(host)))) return null;
  return u.origin;
}

/** The hosts configured as the app's own (APP_URL and APP_HOSTNAMES). */
export function configuredAppHosts(): string[] {
  const main = (process.env.APP_URL ?? "").replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  return [main, ...(process.env.APP_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase())].filter(Boolean);
}

/** The pages host's origin on the server, or null (custom HTML keeps the opaque sandbox). */
export function pagesOrigin(): string | null {
  return parsePagesOrigin(process.env.PUBLIC_PAGES_ORIGIN || process.env.NEXT_PUBLIC_PAGES_ORIGIN, configuredAppHosts());
}

/** Whether a request's host (lower case, no port) is the pages host: public pages only, never the app. */
export function isPagesHost(host: string): boolean {
  const origin = pagesOrigin();
  return !!origin && !!host && new URL(origin).hostname === host;
}

/** The app's main origin (APP_URL), or null. */
export function appMainOrigin(): string | null {
  const v = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/.test(v) ? v : null;
}

/** In the browser: the pages origin (next.config.ts builds it in), or null when it would share a site with this page. */
export function browserPagesOrigin(): string | null {
  return typeof window === "undefined" ? null : parsePagesOrigin(process.env.NEXT_PUBLIC_PAGES_ORIGIN, [window.location.hostname.toLowerCase()]);
}
