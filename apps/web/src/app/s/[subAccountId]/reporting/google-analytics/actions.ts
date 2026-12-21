"use server";

import { agencyGaClient, canConnectAgencyAnalytics, clientGaClient, disconnectClientGa, gaClientAccess, getAgencyAccess, getGaLink, linkGaProperty, listGaProperties, unlinkGaProperty, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import type { GaPropertyGroup } from "@/components/google-analytics/property-picker";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/reporting/google-analytics`;

/** People who may change the account's GA link (app.can_client_ga), checked again by RLS. */
async function assertGa(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "reporting");
  await asUser(async (tx) => {
    const a = await gaClientAccess(tx, subAccountId);
    if (!a.allowed) throw new UserFacingError(a.managed ? "Your agency manages Google Analytics for this account." : "Only admins can connect Google Analytics for this account.");
  });
  return ctx;
}

/** Whether the person is one of the agency's Google Analytics people (they may also link with the agency's connection). */
async function agencyGaAllowed(agencyId: string) {
  const access = await asUser((tx, user) => getAgencyAccess(tx, user.sub, agencyId)).catch(() => null);
  return !!access && canConnectAgencyAnalytics(access);
}

/** The GA4 properties the account's own Google connection sees, and the agency's (for the agency's GA people). */
export async function gaPropertiesAction(subAccountId: string): Promise<DataResult<GaPropertyGroup[]>> {
  return runDataAction(async () => {
    const ctx = await assertGa(subAccountId);
    const agencyAllowed = await agencyGaAllowed(ctx.agency.id);
    return asUser(async (tx) => {
      const groups: GaPropertyGroup[] = [];
      const link = await getGaLink(tx, subAccountId);
      if (link?.source === "client") {
        const client = await clientGaClient(tx, subAccountId);
        if (client) groups.push({ source: "client", label: link.googleEmail ? `Your Google account (${link.googleEmail})` : "Your Google account", properties: await listGaProperties(client) });
      }
      if (agencyAllowed) {
        const client = await agencyGaClient(tx, ctx.agency.id).catch(() => null);
        if (client) groups.push({ source: "agency", label: "The agency's Google account", properties: await listGaProperties(client) });
      }
      if (!groups.length) throw new UserFacingError("Connect Google Analytics first.");
      return groups;
    });
  });
}

export async function linkGaPropertyAction(subAccountId: string, input: { propertyId: string; source: "agency" | "client" }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await assertGa(subAccountId);
    if (input.source === "agency" && !(await agencyGaAllowed(ctx.agency.id))) throw new UserFacingError("Ask your agency owner for the Connect Google Analytics permission.");
    await asUser(async (tx) => {
      const client = input.source === "agency" ? await agencyGaClient(tx, ctx.agency.id) : await clientGaClient(tx, subAccountId);
      await linkGaProperty(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, client);
    });
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function unlinkGaPropertyAction(subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertGa(subAccountId);
    await asUser((tx) => unlinkGaProperty(tx, subAccountId));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function disconnectGaAction(subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertGa(subAccountId);
    await asUser((tx) => disconnectClientGa(tx, subAccountId));
    revalidatePath(path(subAccountId));
    return null;
  });
}
