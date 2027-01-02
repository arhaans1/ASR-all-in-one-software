import { incomingCalls, incomingInvites, incomingVoiceCall } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Calls ringing for the signed-in person (docs/COMM-HUB.md "Calls"), as them (RLS). The call screen's poll behind the
 * Realtime ping reads this rather than a server action: Next runs a page's server actions one at a time, so a poll every
 * few seconds would hold up the person's own saves behind it.
 * `?rooms=1`: also rings into team calls and conferences, and the voice Account Manager's own (docs/VOICE-AGENT.md) (pages from before those ask without it and get the calls alone).
 */
export const GET = busyAs503(async (request: Request) => {
  const rooms = new URL(request.url).searchParams.get("rooms") === "1";
  const body = await asUser(async (tx) => {
    const calls = await incomingCalls(tx);
    if (!rooms) return calls;
    const invites = await incomingInvites(tx);
    const voice = await incomingVoiceCall(tx);
    // Only while it rings.
    return voice ? { calls, invites, voice } : { calls, invites };
  });
  return Response.json(body, { headers: { "cache-control": "private, no-store" } });
});
