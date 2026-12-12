"use server";

import { applyIntakeToCamInputs, assertTeamSide, intakeLinkRecipients, readIntakeSecret, teamApplyIntakeTaxProfile, teamConnectIntakeGateway, UserFacingError, type IntakeCamField, type IntakeSecretKind } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendSignInLink } from "@/lib/supabase/sign-in-link";
import { asUser, requireModule } from "@/lib/session";

/** The team's side of the onboarding intake (the Onboarding tab's Responses). Everything runs as the signed-in person (RLS). */
async function scope(sub: string) {
  const ctx = await requireModule(sub, "projects");
  // The team side only: a client's own owner or admin holds Projects too (docs/ONBOARDING-REVAMP.md §2).
  assertTeamSide(ctx);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}
const refresh = (sub: string) => revalidatePath(`/s/${sub}/dashboard`, "layout");

/** One shared login, for agency owners and admins (onboarding.view_secrets). Read on request, never put in the page. */
export async function revealIntakeSecretAction(sub: string, kind: IntakeSecretKind): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await scope(sub);
    return asUser((tx) => readIntakeSecret(tx, sub, kind));
  }, "revealIntakeSecret");
}

export async function applyIntakeTaxAction(sub: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => teamApplyIntakeTaxProfile(tx, s));
    refresh(sub);
    return null;
  }, "applyIntakeTax");
}

export async function connectIntakeGatewayTeamAction(sub: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => teamConnectIntakeGateway(tx, s));
    refresh(sub);
    return null;
  }, "connectIntakeGatewayTeam");
}

export async function intakeToCamAction(sub: string, funnelId: string): Promise<DataResult<{ filled: IntakeCamField[]; kept: IntakeCamField[] }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    return asUser((tx) => applyIntakeToCamInputs(tx, s, /^[0-9a-f-]{36}$/i.test(funnelId) ? funnelId : null));
  }, "intakeToCam");
}

/**
 * "Email the form link": a one-time sign-in link that opens the onboarding form, to one of the client account's own
 * people (admins and members with Client onboarding). Never creates an account; the person signs in as themselves.
 */
export async function sendIntakeLinkAction(sub: string, userId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    const person = (await asUser((tx) => intakeLinkRecipients(tx, sub)))?.find((p) => p.userId === userId);
    if (!person) throw new UserFacingError("That person can't be sent the form link.");
    const result = await sendSignInLink(person.email, `/s/${sub}/dashboard/onboarding`);
    if (result === "rate_limited") throw new UserFacingError("Too many links were sent just now. Try again in a minute.");
    if (result === "no_account") throw new UserFacingError("That person hasn't finished setting up their sign-in yet. Resend their invitation from Team.");
    if (result === "failed") throw new UserFacingError("The link couldn't be sent. Try again in a minute.");
    return null;
  }, "sendIntakeLink");
}
