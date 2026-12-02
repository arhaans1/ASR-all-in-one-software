"use server";

import { removeAgencyAiKey, saveAgencyAiKey, setBudget, setPrice, setRouting, type GenProvider, type JobType } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

/** Agency → AI settings. The database checks ai_settings.manage on every write. */
const done = (agencyId: string) => revalidatePath(`/agency/${agencyId}/ai`);

export async function saveAiKeyAction(agencyId: string, provider: GenProvider, apiKey: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => saveAgencyAiKey(tx, agencyId, { provider, apiKey }));
    done(agencyId);
    return null;
  });
}
export async function removeAiKeyAction(agencyId: string, provider: GenProvider): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => removeAgencyAiKey(tx, agencyId, provider));
    done(agencyId);
    return null;
  });
}
export async function setRoutingAction(agencyId: string, jobType: JobType, provider: GenProvider, model: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setRouting(tx, agencyId, jobType, provider, model));
    done(agencyId);
    return null;
  });
}
export async function setPriceAction(agencyId: string, input: { provider: GenProvider; model: string; inputPerMtok: number; outputPerMtok: number; cacheReadPerMtok: number; cacheWritePerMtok: number; perImage: Record<string, number>; batchMultiplier: number }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setPrice(tx, agencyId, input));
    done(agencyId);
    return null;
  });
}
export async function setBudgetAction(agencyId: string, subAccountId: string, cap: number | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setBudget(tx, subAccountId, cap));
    done(agencyId);
    return null;
  });
}
