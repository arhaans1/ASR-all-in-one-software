"use server";

import { agencyMetaClient, linkVisibleMetaAdAccount, listAdAccounts, removeMetaAdAccount, removeMetaConnection, saveMetaConnection, UserFacingError, type AdAccountSummary } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/meta-ads`;

export async function saveAgencyMetaAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await assertAgencySection(agencyId, "meta_ads");
    const n = await asUser((tx) => saveMetaConnection(tx, { agencyId, userId: ctx.userId }, { token: formText(form, "token"), appSecret: formText(form, "appSecret") }));
    revalidatePath(path(agencyId));
    return { message: `Connected. This token can see ${n} ad account${n === 1 ? "" : "s"}.` };
  });
}

export async function removeAgencyMetaAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "meta_ads");
    await asUser((tx) => removeMetaConnection(tx, agencyId));
    revalidatePath(path(agencyId));
  });
}

export async function agencyAdAccountsAction(agencyId: string): Promise<DataResult<AdAccountSummary[]>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "meta_ads");
    return asUser(async (tx) => {
      const client = await agencyMetaClient(tx, agencyId);
      if (!client) throw new UserFacingError("Connect the agency's Meta token first.");
      return listAdAccounts(client);
    });
  });
}

/** Adds an ad account to a client account, read with the agency's connection (it must see it). RLS applies. */
export async function linkClientAdAccountAction(agencyId: string, subAccountId: string, account: { id: string }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await assertAgencySection(agencyId, "meta_ads");
    await asUser(async (tx) => linkVisibleMetaAdAccount(tx, { agencyId, subAccountId, userId: ctx.userId }, { adAccountId: account.id, source: "agency" }, await agencyMetaClient(tx, agencyId)));
    revalidatePath(path(agencyId));
    return null;
  });
}

/** Unlinks one of a client account's ad accounts. */
export async function unlinkClientAdAccountAction(agencyId: string, subAccountId: string, accountRowId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "meta_ads");
    await asUser((tx) => removeMetaAdAccount(tx, subAccountId, accountRowId));
    revalidatePath(path(agencyId));
    return null;
  });
}
