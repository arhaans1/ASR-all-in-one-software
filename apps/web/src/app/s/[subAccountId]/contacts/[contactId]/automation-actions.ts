"use server";

import { bulkEnroll, cancelEnrollment, getEnrollment, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

// The contact page's Automations card (docs/CONTACTS.md "Automations"). Same rules as "Add to automation" on the
// contacts list (app.enroll_contacts_manually: automations.edit, the automation switched on) and Stop in an
// automation's activity (app.cancel_enrollment: admins).
const page = (sub: string, contactId: string) => `/s/${sub}/contacts/${contactId}`;

export async function addToAutomationAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "automations");
    const workflowId = formText(form, "workflowId");
    if (!/^[0-9a-f-]{36}$/i.test(workflowId)) throw new UserFacingError("Pick an automation.");
    const added = await asUser((tx) => bulkEnroll(tx, workflowId, [contactId]));
    revalidatePath(page(sub, contactId));
    return { message: added ? "Added to the automation. It starts at the first step." : "They're already in this automation." };
  });
}

export async function stopAutomationRunAction(sub: string, contactId: string, enrollmentId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "automations");
    await asUser(async (tx) => {
      const run = await getEnrollment(tx, sub, enrollmentId);
      if (!run || run.contactId !== contactId) throw new UserFacingError("That automation run isn't on this contact.");
      if (run.status === "active") await cancelEnrollment(tx, enrollmentId);
    });
    revalidatePath(page(sub, contactId));
    return { message: "Stopped. They can be added again later." };
  });
}
