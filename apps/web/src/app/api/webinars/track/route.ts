import { trackWebinar } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/** Attendance pings and offer clicks from the webinar room (signed room token). */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { token?: string; event?: string };
  if (typeof body.token !== "string" || (body.event !== "seen" && body.event !== "offer")) return new Response(null, { status: 400 });
  await withService(getDatabase(), (tx) => trackWebinar(tx, body.token!, body.event as "seen"));
  return new Response(null, { status: 204 });
}
