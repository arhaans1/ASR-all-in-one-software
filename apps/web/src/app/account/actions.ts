"use server";

import { saveMyProfile } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

/** My profile → Profile: name, phone and time zone (only their own; RLS). */
export async function saveMyProfileAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    await asUser((tx, user) =>
      saveMyProfile(tx, user.sub, { fullName: formText(form, "fullName"), phone: formText(form, "phone"), timeZone: formText(form, "timeZone") }),
    );
    revalidatePath("/", "layout");
    return { message: "Profile saved." };
  });
}
