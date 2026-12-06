"use server";

import { saveTaxProfile } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

export async function saveTaxProfileAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx) =>
      saveTaxProfile(tx, { agencyId: ctx.agency.id, subAccountId }, {
        gstin: formText(form, "gstin"),
        legalName: formText(form, "legalName"),
        address: formText(form, "address"),
        hsnSac: formText(form, "hsnSac"),
        gstRate: formText(form, "gstRate") || 18,
        invoicePrefix: formText(form, "invoicePrefix"),
        emailBuyers: form.get("emailBuyers") === "on",
      }),
    );
    revalidatePath(`/s/${subAccountId}/profile`);
    revalidatePath(`/s/${subAccountId}/payments`);
    return { message: "Business profile saved." };
  });
}
