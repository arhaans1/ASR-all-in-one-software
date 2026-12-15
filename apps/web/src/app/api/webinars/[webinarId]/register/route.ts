import { knownVisitorForRegistration, registerForWebinar, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ZodError } from "zod";
import { requestOrigin } from "@/lib/actions";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";
const hits = new Map<string, number[]>();

export async function POST(request: Request, { params }: { params: Promise<{ webinarId: string }> }) {
  const { webinarId } = await params;
  const text = await request.text();
  if (text.length > 20_000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  if (typeof body.hp === "string" && body.hp) return Response.json({ ok: true, room: null });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const recent = (hits.get(`${webinarId}:${ip}`) ?? []).filter((t) => Date.now() - t < 600_000);
  if (recent.length >= 10) return Response.json({ error: "Too many attempts. Please try again later." }, { status: 429 });
  hits.set(`${webinarId}:${ip}`, [...recent, Date.now()]);
  if (hits.size > 5000) hits.clear();
  try {
    const origin = await requestOrigin();
    const tracking = requestTracking(request, body.tracking);
    const token = await withService(getDatabase(), (tx) =>
      registerForWebinar(tx, webinarId, { name: String(body.name ?? ""), email: String(body.email ?? ""), phone: String(body.phone ?? ""), sessionAt: String(body.sessionAt ?? ""), password: String(body.password ?? ""), timezone: String(body.timezone ?? "") }, origin, tracking),
    );
    // The person, hashed, for the page's Pixel (advanced matching with the server's CompleteRegistration).
    const known = await knownVisitorForRegistration((fn) => withService(getDatabase(), fn), webinarId, tracking.event_id).catch(() => null);
    return Response.json({ ok: true, room: `/w/room/${token}`, eventId: tracking.event_id, ...(known ? { am: known.am, ak: known.ak } : {}) });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your details." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("webinar registration failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
