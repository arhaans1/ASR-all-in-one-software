"use server";

import { AGENCY_GA_DENIED, agencyGaClient, canConnectAgencyAnalytics, linkGaProperty, listGaProperties, removeAgencyGaConnection, unlinkGaProperty, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import type { GaPropertyGroup } from "@/components/google-analytics/property-picker";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/google-analytics`;

/**
 * Changing the agency's Google connection and assigning GA4 properties: the agency's owners and roles with "Connect Google
 * Analytics and assign GA4 properties" (agency_analytics.connect). The database checks the same (app.can_agency_ga).
 */
async function assertAgencyGa(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "google_analytics");
  if (!canConnectAgencyAnalytics(ctx)) throw new UserFacingError(AGENCY_GA_DENIED);
  return ctx;
}

/** Every GA4 property the agency's Google account can see (Viewer or more). */
export async function agencyGaPropertiesAction(agencyId: string): Promise<DataResult<GaPropertyGroup[]>> {
  return runDataAction(async () => {
    await assertAgencyGa(agencyId);
    return asUser(async (tx) => {
      const client = await agencyGaClient(tx, agencyId);
      if (!client) throw new UserFacingError("Connect the agency's Google account first.");
      return [{ source: "agency" as const, label: "The agency's Google account", properties: await listGaProperties(client) }];
    });
  });
}

/** Assigns one of the agency's GA4 properties to a client account (read with the agency's connection; it must see it). */
export async function assignGaPropertyAction(agencyId: string, subAccountId: string, input: { propertyId: string; source: "agency" | "client" }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await assertAgencyGa(agencyId);
    if (input.source !== "agency") throw new UserFacingError("Pick one of the agency's properties.");
    await asUser(async (tx) => linkGaProperty(tx, { agencyId, subAccountId, userId: ctx.userId }, { propertyId: input.propertyId, source: "agency" }, await agencyGaClient(tx, agencyId)));
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function unassignGaPropertyAction(agencyId: string, subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencyGa(agencyId);
    await asUser((tx) => unlinkGaProperty(tx, subAccountId));
    revalidatePath(path(agencyId));
    return null;
  });
}

/** Disconnects the agency's Google account (revoked at Google). Properties assigned with it stay linked but stop updating. */
export async function disconnectAgencyGaAction(agencyId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencyGa(agencyId);
    await asUser((tx) => removeAgencyGaConnection(tx, agencyId));
    revalidatePath(path(agencyId));
    return null;
  });
}
