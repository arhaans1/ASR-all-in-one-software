import { FORM_EVENTS, recordFormEvent, type FormBeaconEvent } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { tooManyEvents } from "@/lib/track-event";

export const dynamic = "force-dynamic";

// Forms run on hosted pages, embeds and pop-ups in sandboxed pages, so the beacon is cross-origin. The answer carries nothing.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
const done = () => new Response(null, { status: 204, headers: CORS });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROBOT = /bot|crawl|spider|slurp|preview|lighthouse|facebookexternalhit|whatsapp/i;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/**
 * Form analytics (docs/FORMS.md "Analytics"): the form tells us it was shown, started, moved to a step or sent, with
 * the visitor id. A robot, a bad visitor id or a flood (60 a minute per IP, 1200 per form, per instance) are dropped
 * quietly, and only active forms count (app.record_form_event). Always answers 204.
 */
export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  if (!UUID.test(formId)) return done();
  if (Number(request.headers.get("content-length") ?? 0) > 512) return done();
  if (ROBOT.test(request.headers.get("user-agent") ?? "")) return done();
  let body: { v?: unknown; e?: unknown; s?: unknown };
  try {
    const text = await request.text();
    if (!text || text.length > 512) return done();
    body = JSON.parse(text);
  } catch {
    return done();
  }
  if (!body || typeof body !== "object" || typeof body.v !== "string" || !UUID.test(body.v)) return done();
  if (!(FORM_EVENTS as readonly unknown[]).includes(body.e)) return done();
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || request.headers.get("x-real-ip") || "unknown";
  if (tooManyEvents(`form-ip:${ip}`, 60) || tooManyEvents(`form:${formId}`, 1200)) return done();
  const step = typeof body.s === "number" && Number.isInteger(body.s) ? body.s : 1;
  await recordFormEvent((fn) => withService(getDatabase(), fn), formId, body.v, body.e as FormBeaconEvent, step).catch((e) =>
    console.warn("form event failed", e instanceof Error ? e.message : "error"),
  );
  return done();
}
