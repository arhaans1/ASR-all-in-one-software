"use server";

import { correctFormVerdict, deleteAiCorrection, updateAiCorrection, approvedNextStep, approveFormSubmission, buildFormWithAi, canManage, createForm, getAccountBrandKit, getContact, getForm, getSubmission, sendApprovedEmail, deleteForm, deleteSubmissions, duplicateForm, ensureNumberContactField, saveForm, setFormStatus, UserFacingError, type FormField, type FormSettings } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (subAccountId: string) => `/s/${subAccountId}/forms`;

export async function createFormAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    id = await asUser(async (tx) => {
      // New forms take the brand kit's main colour (docs/BRAND-KIT.md); without a kit they follow the agency's, as before.
      const kit = await getAccountBrandKit(tx, subAccountId);
      const settings = kit.colors[0] ? { primaryColor: kit.colors[0] } : undefined;
      // A new form starts paused (QA 20 Dec: it used to take answers, and start "Form submitted" automations, at once),
      // unless "Accept responses right away" was ticked.
      const status = form.get("acceptNow") === "on" ? "active" : "paused";
      return createForm(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name"), { settings, status });
    });
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

export async function saveFormAction(
  subAccountId: string,
  formId: string,
  data: { name: string; fields: FormField[]; settings: FormSettings },
): Promise<DataResult<FormField[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    const fields = await asUser((tx) => saveForm(tx, subAccountId, formId, data));
    revalidatePath(base(subAccountId));
    return fields;
  });
}

export async function setFormStatusAction(subAccountId: string, formId: string, status: "active" | "paused"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => setFormStatus(tx, subAccountId, formId, status));
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function deleteFormAction(subAccountId: string, formId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => deleteForm(tx, subAccountId, formId));
  });
  if (state?.error) return state;
  revalidatePath(base(subAccountId));
  redirect(base(subAccountId));
}

/** The scoring card's "New Number field": makes (or finds) a Number contact field to save the score in. Admins only, like Contacts → Fields. */
export async function createScoreFieldAction(subAccountId: string, label: string) {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can add contact fields. Ask an admin, or pick an existing Number field.");
    const def = await asUser((tx) => ensureNumberContactField(tx, { agencyId: ctx.agency.id, subAccountId }, label));
    revalidatePath(`/s/${subAccountId}/contacts/fields`);
    return def;
  });
}

/** "Duplicate": a copy of the saved form with its own link (docs/DUPLICATE.md), then opens it. */
export async function duplicateFormAction(subAccountId: string, formId: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    id = await asUser((tx) => duplicateForm(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formId));
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

/** "Build with AI": a form from a description, with the account's own AI key (docs/FORMS.md "Build with AI"). */
export async function buildFormWithAiAction(subAccountId: string, input: { description: string }): Promise<DataResult<{ id: string; name: string; summary: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const out = await buildFormWithAi(asUser, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input);
    revalidatePath(base(subAccountId));
    return out;
  });
}

/** docs/FORMS.md "Find and delete submissions": deletes chosen responses (admins only; RLS decides). Contacts stay. */
export async function deleteSubmissionsAction(subAccountId: string, formId: string, ids: string[]): Promise<DataResult<{ deleted: number }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    if (!canManage(ctx.level)) throw new UserFacingError("Only the account's admins can delete responses.");
    const deleted = await asUser((tx) => deleteSubmissions(tx, subAccountId, formId, Array.isArray(ids) ? ids.map(String) : []));
    revalidatePath(`${base(subAccountId)}/${formId}/submissions`);
    return { deleted };
  });
}

type NextStepSent = { email: "sent" | "failed" | "no_email"; link: string | null };

/** Emails someone the team just approved their next step with their signed pass; the link comes back when that didn't work. */
async function sendNextStep(subAccountId: string, business: string, p: { form: NonNullable<Awaited<ReturnType<typeof getForm>>>; meta: Record<string, string>; contact: Awaited<ReturnType<typeof getContact>> }): Promise<NextStepSent> {
  const { form, contact, meta } = p;
  if (!contact) return { email: "no_email", link: null };
  // Approved already: a problem with the link or the email never undoes it.
  const db = getDatabase();
  const link = await withService(db, (tx) => approvedNextStep(tx, form, { contactId: contact.id, subAccountId, meta })).catch(() => null);
  const email = await withService(db, (tx) => sendApprovedEmail(tx, { contactId: contact.id, subAccountId, email: contact.email, firstName: contact.firstName, business, link })).catch(
    (error) => (console.error("approval email failed", error instanceof Error ? error.message : "error"), "failed" as const),
  );
  return { email, link };
}

/** The form, response and contact a verdict is about, as the person (RLS). */
async function verdictParts(tx: UserTx, subAccountId: string, formId: string, submissionId: string) {
  const [form, row] = [await getForm(tx, subAccountId, formId), await getSubmission(tx, subAccountId, formId, submissionId)];
  if (!form || !row) throw new UserFacingError("That response no longer exists.");
  return { form, row, contact: async () => (row.contactId ? getContact(tx, subAccountId, row.contactId) : null) };
}

/**
 * "Approve anyway" (docs/FORMS.md "AI answer check"): lets a lead the AI turned down through, as the person (the
 * database checks they may), then emails the contact their next step with their signed pass. `link` comes back when the
 * email didn't go, for the team to send. Also an example the AI learns from.
 */
export async function approveSubmissionAction(subAccountId: string, formId: string, submissionId: string): Promise<DataResult<NextStepSent>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const p = await asUser(async (tx) => {
      const { form, row, contact } = await verdictParts(tx, subAccountId, formId, submissionId);
      if (!(await approveFormSubmission(tx, row.id))) throw new UserFacingError("This response was already approved. Reload the page to see it.");
      return { form, meta: row.meta, contact: await contact() };
    });
    // No revalidatePath: it would redraw the page at once and take away the link to copy. The button refreshes when done.
    return sendNextStep(subAccountId, ctx.subAccount.name, p);
  });
}

/** "Wrong call" (docs/FORMS.md "AI qualification training"): an example for the form's next checks; `apply` also changes this lead. */
export async function correctVerdictAction(
  subAccountId: string,
  formId: string,
  submissionId: string,
  input: { shouldBe: "approved" | "rejected"; reason: string; apply: boolean },
): Promise<DataResult<{ approved: NextStepSent | null }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    const p = await asUser(async (tx) => {
      const { form, row, contact } = await verdictParts(tx, subAccountId, formId, submissionId);
      const did = await correctFormVerdict(tx, row.id, input);
      return did === "approved" ? { form, meta: row.meta, contact: await contact() } : null;
    });
    return { approved: p ? await sendNextStep(subAccountId, ctx.subAccount.name, p) : null };
  });
}

export async function updateAiExampleAction(subAccountId: string, formId: string, id: string, input: { shouldBe: "approved" | "rejected"; reason: string }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => updateAiCorrection(tx, subAccountId, formId, id, input));
    return null;
  });
}

export async function deleteAiExampleAction(subAccountId: string, formId: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => deleteAiCorrection(tx, subAccountId, formId, id));
    return { message: "Example deleted." };
  });
}
