import { declineInvite, endCall, endVoiceCall, getCall, incomingVoiceCall } from "@asr/core";
import { nativeCallDone } from "@/lib/native-app";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Decline" on an incoming-call notification (docs/COMM-HUB.md "Calls, callbacks and voice notes"): the service worker
 * posts here without opening the app, and so does the phone app's own Decline (docs/MOBILE-APP.md "Calls"), with the web
 * view's session. As the signed-in person, and only a call still ringing for them (never one
 * they've answered on another device). Same-origin requests only.
 */
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  const { callId } = await params;
  if (!UUID.test(callId)) return new Response("Not found", { status: 404 });
  const done = await nativeCallDone();
  const status = await asUser(async (tx) => {
    const call = await getCall(tx, callId);
    if (!call) {
      // A ring into a team call or conference (the notification carries the ring's own id).
      if ((await incomingVoiceCall(tx))?.id === callId) {
        // The voice Account Manager's own ring (docs/VOICE-AGENT.md "Outgoing calls").
        await endVoiceCall(tx, callId, "hung_up");
        await done(tx, callId);
        return "declined";
      }
      const state = await declineInvite(tx, callId);
      if (state === "declined") await done(tx, callId);
      return state;
    }
    if (call.role !== "callee" || call.status !== "ringing") return call.status;
    const ended = await endCall(tx, callId);
    await done(tx, callId);
    return ended;
  });
  if (!status) return new Response("Not found", { status: 404 });
  return Response.json({ status }, { headers: { "cache-control": "no-store" } });
}
