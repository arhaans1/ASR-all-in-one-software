"use server";

import { setClientGraceDays, setClientPaused } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/** SaaS mode: days a client account keeps working after its plan's payment fails. */
export async function setGraceDaysAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setClientGraceDays(tx, agencyId, formText(form, "graceDays")));
    revalidatePath(`/agency/${agencyId}/features`);
  });
}

/** SaaS mode: pause a client account by hand (its own people lose access), or bring it back. */
export async function setClientPausedAction(agencyId: string, subAccountId: string, paused: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    // Also on the Client accounts list's card menu.
    await assertAgencySection(agencyId, ["clients", "plans"]);
    await asUser((tx) => setClientPaused(tx, subAccountId, paused));
    revalidatePath(`/agency/${agencyId}`);
    revalidatePath(`/s/${subAccountId}`, "layout");
  });
}
