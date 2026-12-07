import { recordPageView, verifyPageEventToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { tooManyEvents } from "@/lib/track-event";

export const dynamic = "force-dynamic";

// Website pages run in a sandbox (an opaque origin), so the beacon is cross-origin. The answer carries nothing.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
const done = () => new Response(null, { status: 204, headers: CORS });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROBOT = /bot|crawl|spider|slurp|preview|lighthouse|facebookexternalhit|whatsapp/i;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * A published page's view for funnel stats (docs/FUNNELS.md "Stats"), sent once per load by the page's tracker with
 * its signed page token and the visitor id. A forged token, a robot, a bad visitor id or a flood (60 a minute per IP,
 * 600 per page, per instance) are dropped quietly. Always answers 204.
 */
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 512) return done();
  if (ROBOT.test(request.headers.get("user-agent") ?? "")) return done();
  let body: { t?: unknown; v?: unknown };
  try {
    const text = await request.text();
    if (!text || text.length > 512) return done();
    body = JSON.parse(text);
  } catch {
    return done();
  }
  if (!body || typeof body !== "object" || typeof body.v !== "string" || !UUID.test(body.v)) return done();
  const pageId = verifyPageEventToken(body.t);
  if (!pageId) return done();
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || request.headers.get("x-real-ip") || "unknown";
  if (tooManyEvents(`view-ip:${ip}`, 60) || tooManyEvents(`view-page:${pageId}`, 600)) return done();
  await recordPageView((fn) => withService(getDatabase(), fn), pageId, body.v).catch((e) => console.warn("page view failed", e instanceof Error ? e.message : "error"));
  return done();
}
