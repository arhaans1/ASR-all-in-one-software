"use server";

import { agencyEmailBrand, createAgency, setFunnelTypeIfAllowed, createSubAccount, INVITE_VALID_DAYS, invitationEmail, onboardClient, sendPlatformEmail, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { appUrl } from "@/lib/app-url";
import { agencySignupAllowed, asUser, requireAgency, requireUser } from "@/lib/session";

export async function createAgencyAction(_: ActionState, form: FormData): Promise<ActionState> {
  let agencyId = "";
  const result = await runAction(async () => {
    if (!agencySignupAllowed()) throw new UserFacingError("New agencies are created by the platform admin.");
    const name = formText(form, "name");
    const slug = formText(form, "slug") || undefined;
    agencyId = await asUser((tx) => createAgency(tx, { name, slug }));
  });
  if (result?.ok) redirect(`/agency/${agencyId}`);
  return result;
}

export async function createSubAccountAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let subAccountId = "";
  const result = await runAction(async () => {
    subAccountId = await asUser((tx) =>
      createSubAccount(tx, {
        agencyId,
        name: formText(form, "name"),
        timezone: formText(form, "timezone") || undefined,
      }),
    );
  });
  if (result?.ok) {
    revalidatePath(`/agency/${agencyId}`);
    redirect(`/s/${subAccountId}/contacts`);
  }
  return result;
}

/**
 * Hierarchy phase 4: create a client (or internal) account on a plan, optionally from a snapshot,
 * and invite its owner as Account owner (the invite email goes out through Resend; the link is also
 * on the account's Team page).
 */
export async function onboardClientAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let target = "";
  const result = await runAction(async () => {
    const ctx = await requireAgency(agencyId);
    const management = formText(form, "management") === "self" ? "self" : "managed";
    const r = await asUser(async (tx) => {
      const r = await onboardClient(tx, agencyId, {
        name: formText(form, "name"),
        kind: formText(form, "kind") === "internal" ? "internal" : "client",
        timezone: formText(form, "timezone") || undefined,
        planId: formText(form, "planId"),
        snapshotId: formText(form, "snapshotId"),
        ownerEmail: formText(form, "ownerEmail"),
        ownerName: formText(form, "ownerName") || undefined,
        management,
        onboardingLock: formText(form, "onboardingLock") === "locked" ? "locked" : "open",
      });
      // The client's funnel type (docs/ONBOARDING-REVAMP.md); no project yet: the team launches it when it's ready.
      // Self-managed accounts have no funnel type or project (§6).
      if (r.status === "created" && r.subAccountId && management === "managed") await setFunnelTypeIfAllowed(tx, r.subAccountId, formText(form, "funnelType"));
      return r;
    });
    if (r.status !== "created" || !r.subAccountId) throw new UserFacingError("The account couldn't be created.");
    if (r.token) {
      const user = await requireUser();
      const meta = (user.user_metadata ?? {}) as { full_name?: string };
      const link = `${await appUrl(ctx.agency.branding)}/invite/${r.token}`;
      await sendPlatformEmail(
        invitationEmail({ to: formText(form, "ownerEmail").trim().toLowerCase(), link, teamName: formText(form, "name").trim(), invitedBy: meta.full_name || ctx.agency.name, validDays: INVITE_VALID_DAYS, brand: agencyEmailBrand(ctx.agency.name, ctx.agency.branding) }),
      ).catch((error) => console.error("onboarding invite email failed", error));
    }
    target = r.token ? `/s/${r.subAccountId}/team` : management === "self" ? `/s/${r.subAccountId}/dashboard` : `/s/${r.subAccountId}/dashboard/project`;
  });
  if (result?.ok) {
    revalidatePath(`/agency/${agencyId}`);
    redirect(target);
  }
  return result;
}
