"use server";

import { applyIntakeToCamInputs, readIntakeSecret, teamApplyIntakeTaxProfile, teamConnectIntakeGateway, type IntakeCamField, type IntakeSecretKind } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** The team's side of the onboarding intake (the project's Intake tab). Everything runs as the signed-in person (RLS). */
async function scope(sub: string) {
  const ctx = await requireModule(sub, "projects");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}
const refresh = (sub: string, projectId: string) => revalidatePath(`/s/${sub}/projects/${projectId}`);

/** One shared login, for agency owners and admins (onboarding.view_secrets). Read on request, never put in the page. */
export async function revealIntakeSecretAction(sub: string, kind: IntakeSecretKind): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await scope(sub);
    return asUser((tx) => readIntakeSecret(tx, sub, kind));
  }, "revealIntakeSecret");
}

export async function applyIntakeTaxAction(sub: string, projectId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => teamApplyIntakeTaxProfile(tx, s));
    refresh(sub, projectId);
    return null;
  }, "applyIntakeTax");
}

export async function connectIntakeGatewayTeamAction(sub: string, projectId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => teamConnectIntakeGateway(tx, s));
    refresh(sub, projectId);
    return null;
  }, "connectIntakeGatewayTeam");
}

export async function intakeToCamAction(sub: string, funnelId: string): Promise<DataResult<{ filled: IntakeCamField[]; kept: IntakeCamField[] }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    return asUser((tx) => applyIntakeToCamInputs(tx, s, /^[0-9a-f-]{36}$/i.test(funnelId) ? funnelId : null));
  }, "intakeToCam");
}
