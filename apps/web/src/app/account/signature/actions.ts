"use server";

import { saveEmailSignature } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

export async function saveEmailSignatureAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const saved = await asUser((tx) => saveEmailSignature(tx, formText(form, "signature")));
    revalidatePath("/account/signature");
    return { message: saved ? "Signature saved." : "Signature removed." };
  });
}
