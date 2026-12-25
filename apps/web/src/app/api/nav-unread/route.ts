import { commClientUnread, countUnreadConversations, getCommHubRail, oneByOne, UserFacingError } from "@asr/core";
import { asUser, requireAgencySection } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "private, no-store" } });

/**
 * Unread counts for the phone's bottom tabs (docs/UI.md "Bottom tabs on phones"), as the signed-in person (RLS applies):
 * `?account=` gives the inbox's conversations with something unread and Team Chat's messages (both tabs of it),
 * `?agency=` the Client Hub's, the same sum as its list shows. What the person can't open counts as 0.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const [account, agency] = [q.get("account") ?? "", q.get("agency") ?? ""];
  try {
    if (UUID.test(account)) {
      const [inbox, chat] = await asUser((tx) => oneByOne(() => countUnreadConversations(tx, account), () => commClientUnread(tx, account)));
      return json({ inbox, chat: chat.agency + chat.team });
    }
    if (UUID.test(agency)) {
      await requireAgencySection(agency, "chat");
      const rail = await asUser((tx) => getCommHubRail(tx, agency));
      return json({ hub: [...(rail.team ? [rail.team] : []), ...rail.groups, ...rail.teammates, ...rail.clients, ...rail.client_dms].reduce((n, r) => n + r.unread, 0) });
    }
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: "Not found." }, { status: 404 });
    throw error;
  }
  return Response.json({ error: "Pass ?account= or ?agency=." }, { status: 400 });
}
