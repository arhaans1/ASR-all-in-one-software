"use server";

import { removeAgencyAiKey, saveAgencyAiKey, setAgencyAiModel, setBudget, setSubAccountAgencyAi, setPrice, setRouting, type GenProvider, type JobType } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/** Agency → AI settings. The database checks ai_settings.manage on every write. */
const done = (agencyId: string) => revalidatePath(`/agency/${agencyId}/ai`);

export async function saveAiKeyAction(agencyId: string, provider: GenProvider, apiKey: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => saveAgencyAiKey(tx, agencyId, { provider, apiKey }));
    done(agencyId);
    return null;
  });
}
/** The model client accounts use with this key (Settings → AI there); null = the provider's default. */
export async function setAiKeyModelAction(agencyId: string, provider: GenProvider, model: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setAgencyAiModel(tx, agencyId, provider, model));
    done(agencyId);
    return null;
  });
}
/** Whether a client account may use the agency's AI keys when it has none of its own. */
export async function setAgencyAiAction(agencyId: string, subAccountId: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setSubAccountAgencyAi(tx, subAccountId, on));
    done(agencyId);
    return null;
  });
}
export async function removeAiKeyAction(agencyId: string, provider: GenProvider): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => removeAgencyAiKey(tx, agencyId, provider));
    done(agencyId);
    return null;
  });
}
export async function setRoutingAction(agencyId: string, jobType: JobType, provider: GenProvider, model: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setRouting(tx, agencyId, jobType, provider, model));
    done(agencyId);
    return null;
  });
}
export async function setPriceAction(agencyId: string, input: { provider: GenProvider; model: string; inputPerMtok: number; outputPerMtok: number; cacheReadPerMtok: number; cacheWritePerMtok: number; perImage: Record<string, number>; batchMultiplier: number }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setPrice(tx, agencyId, input));
    done(agencyId);
    return null;
  });
}
export async function setBudgetAction(agencyId: string, subAccountId: string, cap: number | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => setBudget(tx, subAccountId, cap));
    done(agencyId);
    return null;
  });
}
