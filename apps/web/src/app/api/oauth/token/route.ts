import { tokenGrant } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { basicAuth, json, oauthErrorResponse, preflight, readParams } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const params = await readParams(request);
    return json(await withService(getDatabase(), (tx) => tokenGrant(tx, params, basicAuth(request))));
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
export const OPTIONS = preflight;
