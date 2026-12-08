"use server";

import {
  createCustomObject,
  createObjectRecord,
  deleteCustomObject,
  deleteObjectRecord,
  getCustomObject,
  getObjectRecord,
  importObjectRecords,
  linkableObjectRecords,
  linkedObjectRecords,
  linkRecordContacts,
  linkRecordTo,
  objectFieldDefs,
  setCustomObjectFields,
  unlinkRecordContact,
  unlinkRecordFrom,
  updateCustomObject,
  updateObjectRecord,
  UserFacingError,
  type ObjectFieldInput,
  type ObjectImportResult,
  type ObjectImportRow,
  type RecordLinkKind,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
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

const linkKind = z.enum(["deal", "company"]);
/** Deals live under Opportunities: refresh the board too. */
const refreshLinks = (subAccountId: string, kind: RecordLinkKind) => {
  refresh(subAccountId);
  if (kind === "deal") revalidatePath(`/s/${subAccountId}/opportunities`);
};

/** From a record's page: link one deal or company. From a deal or company: link one record (`recordId` in the form). */
export async function linkRecordToAction(subAccountId: string, kind: RecordLinkKind, recordId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  const k = linkKind.parse(kind);
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const record = recordId ?? formText(form, "recordId");
    const target = formText(form, "targetId");
    await asUser((tx) => linkRecordTo(tx, { agencyId: ctx.agency.id, subAccountId }, record, k, [target]));
  });
  if (result?.ok) refreshLinks(subAccountId, k);
  return result;
}

export async function unlinkRecordFromAction(subAccountId: string, recordId: string, kind: RecordLinkKind, targetId: string): Promise<ActionState> {
  const k = linkKind.parse(kind);
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => unlinkRecordFrom(tx, subAccountId, recordId, k, targetId));
  });
  if (result?.ok) refreshLinks(subAccountId, k);
  return result;
}

export type LinkedRecords = {
  records: { id: string; name: string; objectId: string; objectName: string }[];
  choices: { id: string; name: string; pluralName: string }[];
  canEdit: boolean;
};

/** For the deal panel on the board (a client component): the deal's records and the ones it can be linked to. */
export async function dealRecordsAction(subAccountId: string, dealId: string): Promise<LinkedRecords | null> {
  try {
    const ctx = await requireModule(subAccountId, "contacts");
    const canEdit = ctx.level === "platform_admin" || ctx.permissions.includes("contacts.edit");
    return await asUser(async (tx) => ({
      records: await linkedObjectRecords(tx, subAccountId, "deal", dealId),
      choices: canEdit ? await linkableObjectRecords(tx, subAccountId, "deal", dealId) : [],
      canEdit,
    }));
  } catch {
    // No Contacts module (or the deal is gone): the panel shows nothing.
    return null;
  }
}

/** Import records from CSV rows parsed in the browser. */
export async function importRecordsAction(subAccountId: string, objectId: string, rows: ObjectImportRow[]): Promise<{ error?: string; result?: ObjectImportResult }> {
  let result: ObjectImportResult | undefined;
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    result = await asUser((tx) => importObjectRecords(tx, { agencyId: ctx.agency.id, subAccountId }, objectId, rows));
  });
  if (state?.ok) refresh(subAccountId);
  return { error: state?.error, result };
}
