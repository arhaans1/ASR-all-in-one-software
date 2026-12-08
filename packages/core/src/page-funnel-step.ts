import { funnelSteps, funnels, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";

/** The funnel step a page is (a page is in one funnel at most), or null. Read through RLS. */
export async function pageFunnelStep(tx: UserTx, subAccountId: string, pageId: string): Promise<{ funnelId: string; funnel: string; step: string } | null> {
  const [s] = await tx
    .select({ funnelId: funnelSteps.funnelId, funnel: funnels.name, step: funnelSteps.name })
    .from(funnelSteps)
    .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, pageId)))
    .limit(1);
  return s ?? null;
}
