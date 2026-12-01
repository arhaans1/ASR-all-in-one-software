"use server";

import { agencyMetaClient, listAdAccounts, removeMetaConnection, saveMetaConnection, saveMetaLink, UserFacingError, type AdAccountSummary } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/meta-ads`;

export async function saveAgencyMetaAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAgency(agencyId);
    const n = await asUser((tx) => saveMetaConnection(tx, { agencyId, userId: ctx.userId }, { token: formText(form, "token"), appSecret: formText(form, "appSecret") }));
    revalidatePath(path(agencyId));
    return { message: `Connected. This token can see ${n} ad account${n === 1 ? "" : "s"}.` };
  });
}

export async function removeAgencyMetaAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => removeMetaConnection(tx, agencyId));
    revalidatePath(path(agencyId));
  });
}

export async function agencyAdAccountsAction(agencyId: string): Promise<DataResult<AdAccountSummary[]>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    return asUser(async (tx) => {
      const client = await agencyMetaClient(tx, agencyId);
      if (!client) throw new UserFacingError("Connect the agency's Meta token first.");
      return listAdAccounts(client);
    });
  });
}

/** Links (or changes) a client account's ad account with the agency's connection. */
export async function linkClientAdAccountAction(agencyId: string, subAccountId: string, account: { id: string; name: string }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireAgency(agencyId);
    await asUser((tx) => saveMetaLink(tx, { agencyId, subAccountId, userId: ctx.userId }, { adAccountId: account.id, accountName: account.name, resultType: "auto", resultEvents: [], campaignFilter: "" }));
    revalidatePath(path(agencyId));
    return null;
  });
}
