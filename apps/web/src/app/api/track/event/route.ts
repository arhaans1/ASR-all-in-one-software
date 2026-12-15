import { relayBrowserEvent, verifyPageEventToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { MAX_EVENT_BYTES, tooManyEvents } from "@/lib/track-event";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";

// Website pages run in a sandbox (an opaque origin), so their events are cross-origin. The answer carries nothing.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
const done = () => new Response(null, { status: 204, headers: CORS });

// At most 30 events per IP a minute, and 300 per page (per instance).
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * Custom browser events from window.asrTracking.event(name, data) (docs/FUNNELS.md "Meta events"): relayed to
 * the Conversions API with the browser's event id, so Meta counts the Pixel and server copies once. The
 * dataset comes from the page's signed token; a forged or missing token, an unknown name, an oversized
 * body or a flood are dropped quietly. A visitor who sent a form earlier also sends their signed visitor key (`ak`), so
 * the event carries that contact (only one of the page's own account). Always answers 204, whatever happened.
 */
export async function POST(request: Request) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_EVENT_BYTES) return done();
  let text: string;
  try {
    text = await request.text();
  } catch {
    return done();
  }
  if (!text || text.length > MAX_EVENT_BYTES) return done();
  let body: { t?: unknown; name?: unknown; data?: unknown; event_id?: unknown; tracking?: unknown; ak?: unknown; at?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return done();
  }
  if (!body || typeof body !== "object") return done();
  const pageId = verifyPageEventToken(body.t);
  if (!pageId || typeof body.name !== "string" || typeof body.event_id !== "string") return done();
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || request.headers.get("x-real-ip") || "unknown";
  if (tooManyEvents(`ip:${ip}`, 30) || tooManyEvents(`page:${pageId}`, 300)) return done();
  const tracking = requestTracking(request, body.tracking && typeof body.tracking === "object" ? body.tracking : {});
  tracking.event_id = body.event_id;
  await relayBrowserEvent((fn) => withService(getDatabase(), fn), { pageId, eventName: body.name, data: body.data, eventId: body.event_id, tracking, visitorKey: body.ak, firedAtMs: body.at }).catch((e) =>
    console.warn("meta relay failed", e instanceof Error ? e.message : "error"),
  );
  return done();
}
