import { recordVslWatch } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * Watch-time beats from a paid VSL watch page (docs/FUNNELS.md "Paid VSL call booking"): { page, t (the signed watch
 * token), s (seconds played since the last beat), p (position) }, as JSON from fetch or from navigator.sendBeacon.
 * app.vsl_watch caps the seconds; the answer says whether "Book your call" is unlocked.
 */
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > 1000) return new Response(null, { status: 413 });
  let body: { page?: unknown; t?: unknown; s?: unknown; p?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!body || typeof body !== "object") return new Response(null, { status: 400 });
  const beat = await recordVslWatch((fn) => withService(getDatabase(), fn), { pageId: body.page, token: body.t, seconds: body.s, position: body.p }).catch(() => null);
  if (!beat) return Response.json({ error: "No access" }, { status: 403 });
  return Response.json(beat, { headers: { "cache-control": "no-store" } });
}
