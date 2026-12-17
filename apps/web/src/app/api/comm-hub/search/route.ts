import { searchCommHub, UserFacingError } from "@asr/core";
import { asUser, requireAgencySection } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Messages matching the rail's search (docs/COMM-HUB.md): only chats the signed-in person can read (app.comm_search). */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const agencyId = q.get("agency") ?? "";
  const text = (q.get("q") ?? "").slice(0, 200);
  if (!UUID.test(agencyId)) return Response.json({ error: "Pass ?agency=." }, { status: 400 });
  try {
    await requireAgencySection(agencyId, "chat");
    const hits = await asUser((tx) => searchCommHub(tx, agencyId, text));
    return Response.json({ hits }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
