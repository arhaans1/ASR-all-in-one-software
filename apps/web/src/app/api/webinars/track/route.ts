import { trackWebinar } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/** Watch beats (every 30 s, with the position), offer and handout clicks from the room (signed room token). */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { token?: string; event?: string; offset?: number };
  if (typeof body.token !== "string" || !["seen", "offer", "handout"].includes(String(body.event))) return new Response(null, { status: 400 });
  await withService(getDatabase(), (tx) => trackWebinar(tx, body.token!, body.event as "seen", Number(body.offset) || 0));
  return new Response(null, { status: 204 });
}
