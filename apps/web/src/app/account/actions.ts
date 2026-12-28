"use server";

import { saveMyProfile } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

/**
 * My profile → Profile: name, time zone and the one phone number, for their team and WhatsApp sign-in codes (only their
 * own; RLS). The number isn't touched while viewing as someone else: it's how they sign in.
 */
export async function saveMyProfileAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const me = await requireUser();
    const phone = me.imp ? undefined : formText(form, "phone");
    const saved = await asUser((tx, user) =>
      saveMyProfile(tx, user.sub, { fullName: formText(form, "fullName"), phone, timeZone: formText(form, "timeZone") }),
    );
    revalidatePath("/", "layout");
    return { message: saved === "taken" ? "Profile saved. Another account signs in with this phone number, so it won't get your WhatsApp sign-in codes." : "Profile saved." };
  });
}
