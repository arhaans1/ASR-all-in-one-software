"use server";

import { createNurtureAutomations } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** "Create draft automations" on a nurture sequences document (Project Studio). */
export async function nurtureAutomationsAction(subAccountId: string, itemId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "project_studio");
    const ctx = await requireModule(subAccountId, "automations");
    const ids = (k: string) => form.getAll(k).filter((v): v is string => typeof v === "string" && v !== "");
    await asUser((tx) =>
      createNurtureAutomations(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, itemId, {
        flows: ids("flows") as ("recovery" | "buyer" | "unlock" | "call_booking")[],
        formIds: ids("formIds"),
        productId: formText(form, "productId"),
        courseId: formText(form, "courseId"),
        unlockModule: Number(formText(form, "unlockModule") || 3),
        calendarId: formText(form, "calendarId"),
        whatsapp: (formText(form, "whatsapp") || "qr") as "qr" | "api" | "off",
      }),
    );
    revalidatePath(`/s/${subAccountId}/automations`);
  }, "nurtureAutomations");
  if (state?.error) return state;
  redirect(`/s/${subAccountId}/automations?created=nurture`);
}
