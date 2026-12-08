"use server";

import { applyLibraryTemplate, DELIVERY_STARTERS, saveLibraryTemplate, startAgencyDelivery, UserFacingError, type DeliveryStarter, type LibraryTemplateFolder } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

/** Client delivery (docs/ONBOARDING-REVAMP.md §9). RLS lets only `client_delivery.manage` write; this checks first for a clear message. */
async function manager(agencyId: string) {
  const ctx = await requireAgency(agencyId);
  if (!ctx.permissions.includes("client_delivery.manage")) throw new UserFacingError("Only agency owners and admins can change client delivery.");
  return ctx;
}

const page = (agencyId: string) => `/agency/${agencyId}/client-delivery`;

export async function startDeliveryAction(agencyId: string, starter: DeliveryStarter | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await manager(agencyId);
    if (starter && !(starter in DELIVERY_STARTERS)) throw new UserFacingError("Unknown starter.");
    await asUser((tx) => startAgencyDelivery(tx, agencyId, starter));
    revalidatePath(page(agencyId));
    return null;
  }, "startDelivery");
}

export async function saveLibraryTemplateAction(agencyId: string, folders: LibraryTemplateFolder[]): Promise<DataResult<LibraryTemplateFolder[]>> {
  return runDataAction(async () => {
    await manager(agencyId);
    const saved = await asUser((tx) => saveLibraryTemplate(tx, agencyId, folders));
    revalidatePath(page(agencyId));
    return saved;
  }, "saveLibraryTemplate");
}

export async function applyLibraryTemplateAction(agencyId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await manager(agencyId);
    return asUser((tx) => applyLibraryTemplate(tx, agencyId));
  }, "applyLibraryTemplate");
}
