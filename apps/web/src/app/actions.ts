"use server";

import { createAgency, createSubAccount, slugify, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { agencySignupAllowed, asUser } from "@/lib/session";

export async function createAgencyAction(_: ActionState, form: FormData): Promise<ActionState> {
  let agencyId = "";
  const result = await runAction(async () => {
    if (!agencySignupAllowed()) throw new UserFacingError("New agencies are created by the platform admin.");
    const name = formText(form, "name");
    const slug = formText(form, "slug") || slugify(name);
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
