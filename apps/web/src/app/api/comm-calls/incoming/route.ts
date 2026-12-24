import { incomingCalls, incomingInvites } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Calls ringing for the signed-in person (docs/COMM-HUB.md "Calls"), as them (RLS). The call screen's poll behind the
 * Realtime ping reads this rather than a server action: Next runs a page's server actions one at a time, so a poll every
 * few seconds would hold up the person's own saves behind it.
 * `?rooms=1`: also rings into team calls and conferences (pages from before those ask without it and get the calls alone).
 */
export const GET = busyAs503(async (request: Request) => {
  const rooms = new URL(request.url).searchParams.get("rooms") === "1";
  const body = await asUser(async (tx) => (rooms ? { calls: await incomingCalls(tx), invites: await incomingInvites(tx) } : incomingCalls(tx)));
  return Response.json(body, { headers: { "cache-control": "private, no-store" } });
});
