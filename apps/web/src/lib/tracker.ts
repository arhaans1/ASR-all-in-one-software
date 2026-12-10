import { captureRequestTracking, cleanPageUrl, encodeFields, shouldTrack, TRACKING_HEADER, visitTracking, type CookieSpec } from "@asr/core/tracking";
import { NextResponse, type NextRequest } from "next/server";
import { NOT_FOUND_PAGE_HEADER } from "@asr/core/site-redirects";

/** Visitor pages the native tracker runs on (and client domains, which rewrite to these). */
export const TRACKED_PAGE = /^\/(p|site|f|w|book|pay)\//;

export type PageVisit = { headers: Headers; cookies: CookieSpec[] };

/**
 * One page view (GET): the visitor's tracking cookies to set and the request headers for the page,
 * which carry this visit's tracking (x-asr-trk) so the page can show it before the cookies exist.
 * A tracking header sent by the visitor is always dropped. Prefetches and robots get no cookies.
 */
export function pageVisit(request: NextRequest, host: string, nowMs = Date.now()): PageVisit {
  const headers = new Headers(request.headers);
  headers.delete(TRACKING_HEADER);
  headers.delete(NOT_FOUND_PAGE_HEADER);
  if (request.method !== "GET" || !shouldTrack(request.headers)) return { headers, cookies: [] };
  const url = new URL(request.nextUrl.pathname + request.nextUrl.search, `https://${host || request.nextUrl.host}`);
  // A form in a forms.js pop-up or embed isn't a page of its own: the visit is the page around it (the frame's referrer),
  // so the frame's address never becomes the landing page.
  const framed = request.nextUrl.searchParams.get("asr_parent") === "1";
  const parentPage = framed ? cleanPageUrl(request.headers.get("referer")) : undefined;
  const visit = visitTracking({ url: framed ? (parentPage ?? url.toString()) : url.toString(), cookie: (n) => request.cookies.get(n)?.value, referrer: framed ? null : request.headers.get("referer"), host, nowMs });
  headers.set(TRACKING_HEADER, encodeFields(visit.fields));
  return { headers, cookies: visit.set };
}

/** Adds the visit's cookies to a response (first-party, HTTP headers, never JS). */
export function withVisitCookies<T extends NextResponse>(res: T, visit: PageVisit): T {
  for (const c of visit.cookies) res.cookies.set(c.name, c.value, { path: "/", secure: true, sameSite: "lax", maxAge: c.maxAge, httpOnly: c.httpOnly });
  return res;
}

/** Cookies from a plain Request (route handlers). */
export function cookieReader(request: Request): (name: string) => string | undefined {
  const jar = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    if (!jar.has(name)) {
      try {
        jar.set(name, decodeURIComponent(part.slice(i + 1).trim()));
      } catch {
        jar.set(name, part.slice(i + 1).trim());
      }
    }
  }
  return (name) => jar.get(name);
}

/**
 * A submission's tracking: the visitor's cookies, gaps filled from what the browser sent, and the
 * IP and browser from the request headers (never from the body).
 */
export function requestTracking(request: Request, body: unknown, nowMs = Date.now()) {
  return captureRequestTracking({ headers: request.headers, cookie: cookieReader(request), body, nowMs });
}
