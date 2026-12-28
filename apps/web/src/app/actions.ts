"use server";

import { createAgency, createClientAccount, createSubAccount, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { addToTeam } from "@/lib/add-to-team";
import { agencySignupAllowed, asUser, assertAgencySection } from "@/lib/session";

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
    await assertAgencySection(agencyId, "clients");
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
 * and add its owner as Account owner (they can sign in at once; a welcome email goes out through Resend).
 */
export async function onboardClientAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let target = "";
  const result = await runAction(async () => {
    const ctx = await assertAgencySection(agencyId, "clients");
    const management = formText(form, "management") === "self" ? "self" : "managed";
    const kind = formText(form, "kind") === "internal" ? "internal" : "client";
    // A managed client account needs its funnel type: its project is launched from it straight away (docs/ONBOARDING-REVAMP.md
    // "Project on creation"). Self-managed accounts have no funnel type or project (§6), internal ones no project.
    if (management === "managed" && kind === "client" && !formText(form, "funnelType")) throw new UserFacingError("Pick the client's funnel type.");
    const r = await asUser((tx) =>
      createClientAccount(tx, { agencyId, userId: ctx.userId }, {
        name: formText(form, "name"),
        kind,
        timezone: formText(form, "timezone") || undefined,
        planId: formText(form, "planId"),
        snapshotId: formText(form, "snapshotId"),
        ownerEmail: formText(form, "ownerEmail"),
        ownerPhone: formText(form, "ownerPhone"),
        ownerName: formText(form, "ownerName") || undefined,
        management,
        onboardingLock: formText(form, "onboardingLock") === "locked" ? "locked" : "open",
        funnelType: formText(form, "funnelType") || null,
      }),
    );
    if (r.status !== "created" || !r.subAccountId) throw new UserFacingError("The account couldn't be created.");
    // The owner is on the account at once; if that can't work just now they get an invitation, pending on the Team page.
    const owner = r.token ? await addToTeam({ token: r.token, email: formText(form, "ownerEmail"), phone: formText(form, "ownerPhone"), name: formText(form, "ownerName"), agency: ctx.agency, accountName: formText(form, "name").trim() }) : null;
    target = owner ? `/s/${r.subAccountId}/team${owner.status === "active" && owner.phone === "taken" ? "?owner=phone-taken" : ""}` : management === "self" ? `/s/${r.subAccountId}/dashboard` : `/s/${r.subAccountId}/dashboard/project${r.projectId ? `?project=${r.projectId}` : ""}`;
  });
  if (result?.ok) {
    revalidatePath(`/agency/${agencyId}`);
    redirect(target);
  }
  return result;
}
