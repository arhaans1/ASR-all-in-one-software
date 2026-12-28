import { markTeamNotificationsRead } from "@asr/core";
import { z } from "zod";
import { runDataAction } from "@/lib/actions";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const body = z.object({ ids: z.array(z.uuid()).min(1).max(50) });

/**
 * Marks the signed-in person's own alerts read (docs/ONBOARDING-REVAMP.md "Dismissing alerts"), as them (RLS). A plain
 * request rather than a server action: Next runs a page's server actions one at a time, so a dismissal waited in the
 * browser behind any slow one, and was never sent when the person reloaded or closed the page first. JSON only and
 * from this site only, so another site can't make a signed-in person's browser send one.
 */
export async function POST(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const site = request.headers.get("sec-fetch-site");
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!request.headers.get("content-type")?.startsWith("application/json") || (site && site !== "same-origin") || !z.uuid().safeParse(subAccountId).success || !parsed.success) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const result = await runDataAction<null>(async () => {
    await asUser((tx) => markTeamNotificationsRead(tx, subAccountId, parsed.data.ids));
    return null;
  }, "alerts.read");
  return Response.json(result, { status: result.ok ? 200 : 500, headers: { "cache-control": "private, no-store" } });
}
