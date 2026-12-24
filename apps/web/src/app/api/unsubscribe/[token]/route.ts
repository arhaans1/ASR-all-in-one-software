import { unsubscribe, verifyUnsubscribeToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/** One-click unsubscribe (RFC 8058): mail apps POST here from the List-Unsubscribe header. */
export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!verifyUnsubscribeToken(token)) return new Response("Not found", { status: 404 });
  await withService(getDatabase(), (tx) => unsubscribe(tx, token));
  return new Response("You're unsubscribed.", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/** Opened in a browser instead: the normal page (asks once), on the address it was opened on (a client's domain, say). */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return new Response(null, { status: 303, headers: { location: `/u/${encodeURIComponent(token)}` } });
}
