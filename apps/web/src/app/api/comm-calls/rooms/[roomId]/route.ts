import { leaveRoom, roomSyncInput, syncRoom, UserFacingError, type CallRoomMessage } from "@asr/core";
import { busyAs503 } from "@/lib/database-busy";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A page on a team call, huddle or conference keeps up here (docs/COMM-HUB.md "Group calls, huddles and team calls"):
 * what it handled and its WebRTC messages go in, the people on the call and the messages for it come out; `leave` takes
 * it off. As the signed-in person: app.comm_room_* decide who is on it. Not a server action, so it never waits behind
 * the page's own saves, and can still go out while the page closes. Same-origin requests only.
 */
export const POST = busyAs503(async (request: Request, { params }: { params: Promise<{ roomId: string }> }) => {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  const { roomId } = await params;
  const body = roomSyncInput.safeParse(await request.json().catch(() => null));
  if (!UUID.test(roomId) || !body.success) return new Response("Bad request", { status: 400 });
  const input = body.data;
  try {
    const result = await asUser(async (tx) => {
      if (!input.leave) return syncRoom(tx, roomId, { ...input, messages: input.messages as unknown as CallRoomMessage[] });
      await leaveRoom(tx, roomId, input.session);
      return { on: false, moved: false, answer: null };
    });
    return Response.json(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 403 });
    throw error;
  }
});
