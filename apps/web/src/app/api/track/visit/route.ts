import { shouldTrack, visitTracking } from "@asr/core/tracking";
import { NextResponse } from "next/server";
import { requestHost } from "@/lib/hosts";
import { tooManyEvents } from "@/lib/track-event";
import { cookieReader } from "@/lib/tracker";

export const dynamic = "force-dynamic";

const none = () => NextResponse.json({ fields: {} }, { headers: { "cache-control": "no-store" } });

/**
 * A page view on an edge-cached page (docs/FORMS.md "Tracking"): the same HTML for every visitor carries no visit, so the
 * page's tracker sends its address and referrer here right after it loads, and gets this visit's tracking back with the
 * visitor's first-party cookies (_fbc, _fbp, _asr_vid, _asr_sid, _asr_t), exactly as the proxy sets them on pages it
 * renders. Same-origin only (the page's own domain); robots and floods get nothing.
 */
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 4096 || !shouldTrack(request.headers)) return none();
  let body: { u?: unknown; r?: unknown };
  try {
    const text = await request.text();
    if (!text || text.length > 4096) return none();
    body = JSON.parse(text);
  } catch {
    return none();
  }
  const host = requestHost(request.headers);
  let url: URL;
  try {
    url = new URL(typeof body.u === "string" ? body.u : "");
  } catch {
    return none();
  }
  // Only the page's own address: a page can't set cookies for a visit somewhere else.
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.hostname.toLowerCase() !== host) return none();
  const ip = request.headers.get("cf-connecting-ip") || (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooManyEvents(`visit-ip:${ip}`, 120)) return none();
  const referrer = typeof body.r === "string" && body.r.length <= 2000 ? body.r : null;
  const visit = visitTracking({ url: url.toString(), cookie: cookieReader(request), referrer, host, nowMs: Date.now() });
  const res = NextResponse.json({ fields: visit.fields }, { headers: { "cache-control": "no-store" } });
  for (const c of visit.set) res.cookies.set(c.name, c.value, { path: "/", secure: true, sameSite: "lax", maxAge: c.maxAge, httpOnly: c.httpOnly });
  return res;
}
