import { registerClient } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { json, oauthErrorResponse, preflight } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/** RFC 7591 dynamic client registration (open, as MCP clients expect). */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    return json(await withService(getDatabase(), (tx) => registerClient(tx, body)), 201);
  } catch (error) {
    return oauthErrorResponse(error);
  }
}
export const OPTIONS = preflight;
