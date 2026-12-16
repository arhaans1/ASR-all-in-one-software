"use server";

import { AGENCY_META_DENIED, agencyMetaClient, canConnectAgencyMeta, linkVisibleMetaAdAccount, listAdAccounts, removeClientMetaToken, removeMetaAdAccount, removeMetaConnection, saveMetaConnection, UserFacingError, type AdAccountSummary } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/meta-ads`;

/**
 * Changing the agency's Meta connection and linking client ad accounts: the agency's owners and roles with "Connect Meta
 * and link ad accounts" (agency_meta.connect). The database checks the same (app.can_agency_meta).
 */
async function assertAgencyMeta(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "meta_ads");
  if (!canConnectAgencyMeta(ctx)) throw new UserFacingError(AGENCY_META_DENIED);
  return ctx;
}

export async function saveAgencyMetaAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await assertAgencyMeta(agencyId);
    const n = await asUser((tx) => saveMetaConnection(tx, { agencyId, userId: ctx.userId }, { token: formText(form, "token"), appSecret: formText(form, "appSecret") }));
    revalidatePath(path(agencyId));
    return { message: `Connected. This token can see ${n} ad account${n === 1 ? "" : "s"}.` };
  });
}

export async function removeAgencyMetaAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencyMeta(agencyId);
    await asUser((tx) => removeMetaConnection(tx, agencyId));
    revalidatePath(path(agencyId));
  });
}

export async function agencyAdAccountsAction(agencyId: string): Promise<DataResult<AdAccountSummary[]>> {
  return runDataAction(async () => {
    await assertAgencyMeta(agencyId);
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
    const ctx = await assertAgencyMeta(agencyId);
    await asUser(async (tx) => linkVisibleMetaAdAccount(tx, { agencyId, subAccountId, userId: ctx.userId }, { adAccountId: account.id, source: "agency" }, await agencyMetaClient(tx, agencyId)));
    revalidatePath(path(agencyId));
    return null;
  });
}

/** Unlinks one of a client account's ad accounts. */
export async function unlinkClientAdAccountAction(agencyId: string, subAccountId: string, accountRowId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencyMeta(agencyId);
    await asUser((tx) => removeMetaAdAccount(tx, subAccountId, accountRowId));
    revalidatePath(path(agencyId));
    return null;
  });
}

/**
 * Disconnects a client account's own Meta connection (Facebook Login or its own token) and unlinks the ad accounts read
 * with it; nothing changes in Meta. How the agency takes over an account it manages (docs/META_ADS.md "Managed accounts").
 */
export async function removeClientConnectionAction(agencyId: string, subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencyMeta(agencyId);
    await asUser((tx) => removeClientMetaToken(tx, subAccountId));
    revalidatePath(path(agencyId));
    return { message: "Disconnected the client's own Meta connection." };
  });
}
