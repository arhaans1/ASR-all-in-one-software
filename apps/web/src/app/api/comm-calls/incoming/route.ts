import { incomingCalls } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Calls ringing for the signed-in person (docs/COMM-HUB.md "Calls"), as them (RLS). The call screen's poll behind the
 * Realtime ping reads this rather than a server action: Next runs a page's server actions one at a time, so a poll every
 * few seconds would hold up the person's own saves behind it.
 */
export const GET = busyAs503(async () => {
  const calls = await asUser((tx) => incomingCalls(tx));
  return Response.json(calls, { headers: { "cache-control": "private, no-store" } });
});
