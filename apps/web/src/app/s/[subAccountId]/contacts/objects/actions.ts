"use server";

import {
  createCustomObject,
  createObjectRecord,
  deleteCustomObject,
  deleteObjectRecord,
  getCustomObject,
  getObjectRecord,
  linkRecordContacts,
  objectFieldDefs,
  setCustomObjectFields,
  unlinkRecordContact,
  updateCustomObject,
  updateObjectRecord,
  UserFacingError,
  type ObjectFieldInput,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { rawCustomValues } from "@/components/custom-field-input";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** Records show on contacts too: refresh everything under Contacts. */
const refresh = (subAccountId: string) => revalidatePath(`/s/${subAccountId}/contacts`, "layout");
const base = (subAccountId: string) => `/s/${subAccountId}/contacts/objects`;

function objectFromForm(form: FormData) {
  return {
    name: formText(form, "name"),
    pluralName: formText(form, "pluralName"),
    primaryLabel: formText(form, "primaryLabel"),
    description: formText(form, "description"),
  };
}

export async function createObjectAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    id = await asUser((tx) => createCustomObject(tx, { agencyId: ctx.agency.id, subAccountId }, objectFromForm(form)));
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(`${base(subAccountId)}/${id}?fields=1`);
}

export async function updateObjectAction(subAccountId: string, objectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => updateCustomObject(tx, subAccountId, objectId, objectFromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function saveObjectFieldsAction(subAccountId: string, objectId: string, fields: ObjectFieldInput[]): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => setCustomObjectFields(tx, subAccountId, objectId, fields));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function deleteObjectAction(subAccountId: string, objectId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteCustomObject(tx, subAccountId, objectId));
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(base(subAccountId));
}

export async function createRecordAction(subAccountId: string, objectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    id = await asUser(async (tx) => {
      const o = await getCustomObject(tx, subAccountId, objectId);
      if (!o) throw new UserFacingError("That object no longer exists.");
      return createObjectRecord(tx, { agencyId: ctx.agency.id, subAccountId }, o.id, {
        name: formText(form, "name"),
        values: rawCustomValues(objectFieldDefs(o.fields), form),
      });
    });
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(`${base(subAccountId)}/${objectId}/${id}`);
}

export async function updateRecordAction(subAccountId: string, recordId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser(async (tx) => {
      const r = await getObjectRecord(tx, subAccountId, recordId);
      if (!r) throw new UserFacingError("That record no longer exists.");
      await updateObjectRecord(tx, subAccountId, r.id, { name: formText(form, "name"), values: rawCustomValues(objectFieldDefs(r.object.fields), form) });
    });
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function deleteRecordAction(subAccountId: string, objectId: string, recordId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteObjectRecord(tx, subAccountId, recordId));
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(`${base(subAccountId)}/${objectId}`);
}

/** From a record's page: link one contact. */
export async function linkContactToRecordAction(subAccountId: string, recordId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) => linkRecordContacts(tx, { agencyId: ctx.agency.id, subAccountId }, recordId, [formText(form, "contactId")]));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

/** From a contact's page: link one record. */
export async function linkRecordToContactAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) => linkRecordContacts(tx, { agencyId: ctx.agency.id, subAccountId }, formText(form, "recordId"), [contactId]));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function unlinkRecordContactAction(subAccountId: string, recordId: string, contactId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => unlinkRecordContact(tx, subAccountId, recordId, contactId));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}
