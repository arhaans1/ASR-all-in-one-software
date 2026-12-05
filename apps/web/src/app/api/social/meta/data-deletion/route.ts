import { handleMetaDataDeletion, signedRequestFromBody } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";

export const dynamic = "force-dynamic";

/**
 * Meta's data deletion callback for the social planner's Facebook app (docs/SOCIAL.md "Data deletion"). Public: Meta's
 * signed_request (signed with SOCIAL_META_APP_SECRET, or META_APP_SECRET) names the user. Their connected Pages and
 * Instagram accounts are disconnected and the tokens deleted; Meta shows the person the status link and code.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const signed = signedRequestFromBody(raw, request.headers.get("content-type"));
  const run = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(getDatabase(), fn);
  const result = await handleMetaDataDeletion(run, signed, await requestOrigin());
  return result ? Response.json(result) : Response.json({ error: "Invalid signed_request" }, { status: 400 });
}
