import { revokeOAuthToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { basicAuth, oauthErrorResponse, preflight, readParams } from "@/lib/oauth-http";
import { CORS } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/** RFC 7009: always 200 for a known client, whether or not the token existed. */
export async function POST(request: Request) {
  try {
    const p = await readParams(request);
    const basic = basicAuth(request);
    const clientId = basic?.clientId ?? p.client_id;
    if (!p.token || !clientId) return Response.json({ error: "invalid_request" }, { status: 400, headers: CORS });
    await withService(getDatabase(), (tx) => revokeOAuthToken(tx, p.token!, clientId, basic?.secret ?? p.client_secret ?? null));
    return new Response(null, { status: 200, headers: CORS });
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
export const OPTIONS = preflight;
