import { getHuddle } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An internal chat's live huddle (docs/COMM-HUB.md "Group calls, huddles and team calls"): who's in, for the chat's
 * banner. Read as the signed-in person; null for anyone who can't read that chat (a client never can).
 */
export const GET = busyAs503(async (request: Request) => {
  const conversation = new URL(request.url).searchParams.get("conversation") ?? "";
  if (!UUID.test(conversation)) return new Response("Bad request", { status: 400 });
  const huddle = await asUser((tx) => getHuddle(tx, conversation));
  return Response.json({ huddle }, { headers: { "cache-control": "private, no-store" } });
});
