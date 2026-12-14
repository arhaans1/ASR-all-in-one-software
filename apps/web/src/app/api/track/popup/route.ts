import { POPUP_EVENTS, recordPopupEvent, verifyPageEventToken, type PopupBeaconEvent } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { tooManyEvents } from "@/lib/track-event";

export const dynamic = "force-dynamic";

// Sent by the page's tracker (same as /api/track/view). The answer carries nothing.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
const done = () => new Response(null, { status: 204, headers: CORS });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POPUP = /^(main|pp-[a-z0-9]{4,20})$/;
const ROBOT = /bot|crawl|spider|slurp|preview|lighthouse|facebookexternalhit|whatsapp/i;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * Pop-up numbers (docs/FUNNELS.md "Pop-up numbers"): a published page's pop-up opened ('open') or its form was sent or
 * a call booked in it ('convert'), with the page's signed token and the visitor id. A forged token, a robot, a bad
 * visitor or pop-up id or a flood (60 a minute per IP, 600 per page, per instance) are dropped quietly, and only pop-ups
 * the published page has count (app.record_popup_event). Always answers 204.
 */
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 512) return done();
  if (ROBOT.test(request.headers.get("user-agent") ?? "")) return done();
  let body: { t?: unknown; v?: unknown; p?: unknown; e?: unknown };
  try {
    const text = await request.text();
    if (!text || text.length > 512) return done();
    body = JSON.parse(text);
  } catch {
    return done();
  }
  if (!body || typeof body !== "object" || typeof body.v !== "string" || !UUID.test(body.v)) return done();
  if (typeof body.p !== "string" || !POPUP.test(body.p) || !(POPUP_EVENTS as readonly unknown[]).includes(body.e)) return done();
  const pageId = verifyPageEventToken(body.t);
  if (!pageId) return done();
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || request.headers.get("x-real-ip") || "unknown";
  if (tooManyEvents(`popup-ip:${ip}`, 60) || tooManyEvents(`popup-page:${pageId}`, 600)) return done();
  await recordPopupEvent((fn) => withService(getDatabase(), fn), pageId, body.p, body.v, body.e as PopupBeaconEvent).catch((e) =>
    console.warn("pop-up event failed", e instanceof Error ? e.message : "error"),
  );
  return done();
}
