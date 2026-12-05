import { handleMetaDeauthorize, signedRequestFromBody } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * Meta's deauthorize callback (the person removed the app in their Facebook settings). Public: Meta's signed_request
 * names the user; the accounts they connected are disconnected, since their Page tokens stop working.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const signed = signedRequestFromBody(raw, request.headers.get("content-type"));
  const run = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(getDatabase(), fn);
  const r = await handleMetaDeauthorize(run, signed);
  return r.ok ? Response.json({ ok: true }) : Response.json({ error: "Invalid signed_request" }, { status: 400 });
}
