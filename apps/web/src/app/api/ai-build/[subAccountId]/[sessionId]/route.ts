import { loadBuildState } from "@/lib/ai-builder/state";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A build's state for the builder screen (lib/ai-builder/state.ts), read as the signed-in person (RLS). */
export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string; sessionId: string }> }) {
  const { subAccountId, sessionId } = await params;
  if (!UUID.test(subAccountId) || !UUID.test(sessionId)) return Response.json({ error: "Not found." }, { status: 404 });
  await requireModule(subAccountId, "funnels");
  const state = await asUser((tx) => loadBuildState(tx, subAccountId, sessionId));
  if (!state) return Response.json({ error: "That build no longer exists." }, { status: 404 });
  return Response.json(state, { headers: { "cache-control": "private, no-store" } });
}
