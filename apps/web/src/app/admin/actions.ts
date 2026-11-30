"use server";

import { adminCreateAgency, inviteToAgency, setAgencyPlan, slugify } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSuperAdmin } from "@/lib/session";

/** Super admin: create an agency and an invite link for its owner, in one step. */
export async function createAgencyWithOwnerAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    const name = formText(form, "name");
    const slug = formText(form, "slug") || slugify(name);
    const token = await asUser(async (tx, user) => {
      const agencyId = await adminCreateAgency(tx, { name, slug });
      const invite = await inviteToAgency(tx, { agencyId, userId: user.sub }, { email: formText(form, "ownerEmail"), role: "owner" });
      return invite.token;
    });
    revalidatePath("/admin");
    return { link: `${await requestOrigin()}/invite/${token}`, message: `Agency "${name}" created. Send this link to its owner.` };
  });
}

/** Super admin: move an agency to another plan (limits apply immediately). */
export async function setAgencyPlanAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => setAgencyPlan(tx, agencyId, formText(form, "plan")));
    revalidatePath("/admin");
  });
}
