import { recordVslWatch, verifyVslWatchToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestHost } from "@/lib/hosts";
import { vslReveal } from "@/lib/vsl-reveal";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/i;

/**
 * Watch-time beats from a paid VSL watch page (docs/FUNNELS.md "Paid VSL call booking"): { page, t (the signed watch
 * token), s (seconds played since the last beat), p (position) }, as JSON from fetch or from navigator.sendBeacon.
 * app.vsl_watch caps the seconds; the answer says whether "Book your call" is unlocked.
 *
 * Once it is, a beat that asks for them (r: 1, with the page's address: a = account, g = slug) also gets what the page
 * held back until then (docs/FUNNELS.md "Hide until the video unlocks"): the parts hidden until the video unlocks, the
 * buyer's booking link and the player's own button. Only after app.vsl_watch, on the server, said it's unlocked.
 */
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > 1000) return new Response(null, { status: 413 });
  let body: { page?: unknown; t?: unknown; s?: unknown; p?: unknown; a?: unknown; g?: unknown; r?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!body || typeof body !== "object") return new Response(null, { status: 400 });
  const beat = await recordVslWatch((fn) => withService(getDatabase(), fn), { pageId: body.page, token: body.t, seconds: body.s, position: body.p }).catch(() => null);
  if (!beat) return Response.json({ error: "No access" }, { status: 403 });
  const wantsReveal = beat.unlocked && body.r === 1 && typeof body.a === "string" && UUID.test(body.a) && typeof body.g === "string" && SLUG.test(body.g);
  const contactId = wantsReveal ? verifyVslWatchToken(String(body.page), body.t) : null;
  const reveal = contactId
    ? await vslReveal({ pageId: String(body.page), subAccountId: String(body.a), slug: String(body.g), contactId, host: requestHost(request.headers) }).catch(() => null)
    : undefined;
  return Response.json(reveal === undefined ? beat : { ...beat, reveal }, { headers: { "cache-control": "no-store" } });
}
