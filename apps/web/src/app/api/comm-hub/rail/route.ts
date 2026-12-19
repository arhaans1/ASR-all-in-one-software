import { getClientHubRail, UserFacingError } from "@asr/core";
import { asUser, requireAgencySection } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Client Hub's rail (docs/COMM-HUB.md), for its live refresh: as the signed-in person, agency members only. */
export async function GET(request: Request) {
  const agencyId = new URL(request.url).searchParams.get("agency") ?? "";
  if (!UUID.test(agencyId)) return Response.json({ error: "Pass ?agency=." }, { status: 400 });
  try {
    await requireAgencySection(agencyId, "chat");
    const rail = await asUser((tx) => getClientHubRail(tx, agencyId));
    return Response.json(rail, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
