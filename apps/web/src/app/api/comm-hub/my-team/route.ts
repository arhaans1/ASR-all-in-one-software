import { commClientUnread, getMyTeam, UserFacingError } from "@asr/core";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Team Chat's My team list, for its live refresh (docs/COMM-HUB.md "My team"): the person's channels and teammates, and
 * the unread counts on the two tabs. Only the client account's own people get it; for the agency's team, a support or
 * owner visit, "log in as", internal workspaces and other accounts the database returns nothing and this is a 404.
 */
export async function GET(request: Request) {
  const account = new URL(request.url).searchParams.get("account") ?? "";
  if (!UUID.test(account)) return Response.json({ error: "Pass ?account=." }, { status: 400 });
  try {
    const body = await asUser(async (tx) => {
      const team = await getMyTeam(tx, account);
      return team && { team, unread: await commClientUnread(tx, account) };
    });
    if (!body) return Response.json({ error: "Not found." }, { status: 404 });
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: "Not found." }, { status: 404 });
    throw error;
  }
}
