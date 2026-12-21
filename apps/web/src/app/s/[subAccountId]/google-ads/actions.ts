"use server";

import {
  assertClientGoogleAds,
  linkGoogleAdsAccount,
  listLinkableGoogleAdsAccounts,
  removeClientGoogleAds,
  revokeGoogleToken,
  unlinkGoogleAdsAccount,
  UserFacingError,
  type LinkableGoogleAdsAccount,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/google-ads`;
const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

/**
 * Google Ads → Settings (the account's own Google sign-in and its linked accounts): on a self-managed account its
 * admins or the agency's Google Ads people; on one the agency manages, only the agency's (app.can_client_google_ads,
 * the same rule as RLS; docs/GOOGLE_ADS.md "Who can connect").
 */
async function requireAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "google_ads");
  await asUser((tx) => assertClientGoogleAds(tx, subAccountId));
  return ctx;
}

/** What this person can link: the account's own sign-in's accounts and, for the agency's people, the agency MCC's. */
export async function linkableGoogleAdsAction(subAccountId: string): Promise<DataResult<{ accounts: LinkableGoogleAdsAccount[]; errors: string[] }>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    return asUser((tx) => listLinkableGoogleAdsAccounts(tx, subAccountId, { agency: AGENCY_LEVELS.includes(ctx.level) }));
  });
}

/** Links a customer account; the connection it's read with must see it (checked with Google, and RLS on the row). */
export async function linkGoogleAdsAction(subAccountId: string, input: { customerId: string; source: "agency" | "client" }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    if (input.source !== "agency" && input.source !== "client") throw new UserFacingError("Pick a Google Ads account.");
    await asUser((tx) => linkGoogleAdsAccount(tx, { agencyId: ctx.agency.id, subAccountId, customerId: input.customerId, source: input.source, userId: ctx.userId }));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function unlinkGoogleAdsAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => unlinkGoogleAdsAccount(tx, subAccountId, formText(form, "id")));
    revalidatePath(path(subAccountId));
    return { message: "Unlinked. Its numbers left this dashboard; nothing changed in Google Ads." };
  });
}

/** Removes the account's own Google sign-in (and the accounts linked with it), and revokes the token at Google. */
export async function disconnectGoogleAdsAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const token = await asUser((tx) => removeClientGoogleAds(tx, subAccountId));
    if (token) await revokeGoogleToken(token);
    revalidatePath(path(subAccountId));
    return { message: "Disconnected Google Ads." };
  });
}
