"use server";

import {
  AGENCY_GOOGLE_ADS_DENIED,
  canConnectAgencyGoogleAds,
  disconnectAgencyGoogleAds,
  linkGoogleAdsAccount,
  revokeGoogleToken,
  setAgencyGoogleAdsManager,
  unlinkGoogleAdsAccount,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/google-ads`;

/**
 * The agency's Google Ads connection and assigning its manager account's client accounts: the agency's owners and
 * roles with "Connect Google Ads and link ad accounts" (agency_google_ads.connect). The database checks the same
 * (app.can_agency_google_ads).
 */
async function assertAgencyGoogleAds(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "google_ads");
  if (!canConnectAgencyGoogleAds(ctx)) throw new UserFacingError(AGENCY_GOOGLE_ADS_DENIED);
  return ctx;
}

/** Which manager (MCC) account is sent as login-customer-id. */
export async function setManagerAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencyGoogleAds(agencyId);
    await asUser((tx) => setAgencyGoogleAdsManager(tx, agencyId, formText(form, "manager")));
    revalidatePath(path(agencyId));
    return { message: "Manager account saved." };
  });
}

/** Assigns one of the MCC's client accounts to a client account (read with the agency's connection; RLS applies). */
export async function assignGoogleAdsAction(agencyId: string, input: { customerId: string; subAccountId: string }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await assertAgencyGoogleAds(agencyId);
    if (!/^[0-9a-f-]{36}$/i.test(input.subAccountId)) throw new UserFacingError("Pick a client account.");
    await asUser((tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: input.subAccountId, customerId: input.customerId, source: "agency", userId: ctx.userId }));
    revalidatePath(path(agencyId));
    return null;
  });
}

/** Unlinks a client account's Google Ads account (agency-assigned or the client's own). */
export async function unlinkGoogleAdsAccountAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencyGoogleAds(agencyId);
    await asUser((tx) => unlinkGoogleAdsAccount(tx, formText(form, "subAccountId"), formText(form, "id")));
    revalidatePath(path(agencyId));
    return { message: "Unlinked." };
  });
}

/** Removes the agency's Google sign-in (assigned accounts stay linked but stop syncing until it's connected again). */
export async function disconnectAgencyGoogleAdsAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencyGoogleAds(agencyId);
    const token = await asUser((tx) => disconnectAgencyGoogleAds(tx, agencyId));
    if (token) await revokeGoogleToken(token);
    revalidatePath(path(agencyId));
    return { message: "Disconnected the agency's Google Ads." };
  });
}
