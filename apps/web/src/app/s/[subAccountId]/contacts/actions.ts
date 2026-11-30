"use server";

import { addNote, canManage, createContact, deleteContact, updateContact } from "@asr/core";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

function contactFromForm(form: FormData) {
  return {
    firstName: formText(form, "firstName"),
    lastName: formText(form, "lastName"),
    email: formText(form, "email"),
    phone: formText(form, "phone"),
    companyName: formText(form, "companyName"),
    source: formText(form, "source"),
    tags: formText(form, "tags")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
  };
}

export async function createContactAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) =>
      createContact(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactFromForm(form)),
    );
  });
  if (result?.ok) revalidatePath(`/s/${subAccountId}/contacts`);
  return result;
}

export async function updateContactAction(
  subAccountId: string,
  contactId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => updateContact(tx, subAccountId, contactId, contactFromForm(form)));
  });
  if (result?.ok) revalidatePath(`/s/${subAccountId}/contacts/${contactId}`);
  return result;
}

export async function deleteContactAction(subAccountId: string, contactId: string): Promise<void> {
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound(); // deleting is for admins and agency staff
  await asUser((tx) => deleteContact(tx, subAccountId, contactId));
  revalidatePath(`/s/${subAccountId}/contacts`);
  redirect(`/s/${subAccountId}/contacts`);
}

export async function addNoteAction(
  subAccountId: string,
  contactId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) =>
      addNote(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, {
        body: formText(form, "body"),
      }),
    );
  });
  if (result?.ok) revalidatePath(`/s/${subAccountId}/contacts/${contactId}`);
  return result;
}
