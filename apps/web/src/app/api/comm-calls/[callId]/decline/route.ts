import { endCall, getCall } from "@asr/core";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Decline" on an incoming-call notification (docs/COMM-HUB.md "Calls, callbacks and voice notes"): the service worker
 * posts here without opening the app. As the signed-in person, and only a call still ringing for them (never one
 * they've answered on another device). Same-origin requests only.
 */
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  const { callId } = await params;
  if (!UUID.test(callId)) return new Response("Not found", { status: 404 });
  const status = await asUser(async (tx) => {
    const call = await getCall(tx, callId);
    if (!call) return null;
    if (call.role !== "callee" || call.status !== "ringing") return call.status;
    return endCall(tx, callId);
  });
  if (!status) return new Response("Not found", { status: 404 });
  return Response.json({ status }, { headers: { "cache-control": "no-store" } });
}
