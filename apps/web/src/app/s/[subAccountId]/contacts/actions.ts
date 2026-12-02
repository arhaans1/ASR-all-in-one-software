"use server";

import {
  addNote,
  bulkAddTag,
  bulkDeleteContacts,
  bulkRemoveTag,
  canManage,
  createContact,
  createCustomField,
  deleteContact,
  deleteCustomField,
  importContacts,
  normalizeContactPhones,
  IMPORT_BATCH_MAX,
  listCustomFields,
  parseCustomValues,
  updateContact,
  updateCustomField,
  UserFacingError,
  type CustomFieldDef,
  type ImportOptions,
  type ImportResult,
  type ImportRow,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { rawCustomValues } from "@/components/custom-field-input";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const listPath = (subAccountId: string) => `/s/${subAccountId}/contacts`;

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

/** Custom field inputs are named `cf:<key>`; see components/custom-field-input. */
function customFromForm(defs: CustomFieldDef[], form: FormData) {
  const parsed = parseCustomValues(defs, rawCustomValues(defs, form));
  if (parsed.errors.length) throw new UserFacingError(parsed.errors[0]!);
  return { set: parsed.set, clear: parsed.clear };
}

async function withDefs<T>(subAccountId: string, fn: (tx: UserTx, defs: CustomFieldDef[]) => Promise<T>) {
  return asUser(async (tx) => fn(tx, await listCustomFields(tx, subAccountId)));
}

export async function createContactAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await withDefs(subAccountId, (tx, defs) =>
      createContact(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactFromForm(form), customFromForm(defs, form)),
    );
    revalidatePath(listPath(subAccountId));
  });
}

export async function updateContactAction(
  subAccountId: string,
  contactId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await withDefs(subAccountId, (tx, defs) => updateContact(tx, subAccountId, contactId, contactFromForm(form), customFromForm(defs, form)));
    revalidatePath(`${listPath(subAccountId)}/${contactId}`);
  });
}

export async function deleteContactAction(subAccountId: string, contactId: string): Promise<void> {
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound(); // deleting is for admins and agency staff
  await asUser((tx) => deleteContact(tx, subAccountId, contactId));
  revalidatePath(listPath(subAccountId));
  redirect(listPath(subAccountId));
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
      addNote(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, { body: formText(form, "body") }),
    );
  });
  if (result?.ok) revalidatePath(`${listPath(subAccountId)}/${contactId}`);
  return result;
}

// ── Bulk actions (called directly from the contacts table) ──────────────────────────

export async function bulkTagAction(subAccountId: string, ids: string[], tag: string, mode: "add" | "remove"): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const n = await asUser((tx) => (mode === "add" ? bulkAddTag : bulkRemoveTag)(tx, subAccountId, ids, tag));
    revalidatePath(listPath(subAccountId));
    return { message: `${mode === "add" ? "Tagged" : "Untagged"} ${n} ${n === 1 ? "contact" : "contacts"}.` };
  });
}

export async function bulkDeleteAction(subAccountId: string, ids: string[]): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can delete contacts.");
    const n = await asUser((tx) => bulkDeleteContacts(tx, subAccountId, ids));
    revalidatePath(listPath(subAccountId));
    return { message: `Deleted ${n} ${n === 1 ? "contact" : "contacts"}.` };
  });
}

// ── Import (the browser sends mapped rows in batches) ───────────────────────────────

export async function importBatchAction(
  subAccountId: string,
  rows: ImportRow[],
  options: ImportOptions,
): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string }> {
  try {
    const ctx = await requireModule(subAccountId, "contacts");
    if (!Array.isArray(rows) || rows.length > IMPORT_BATCH_MAX) throw new UserFacingError("Too many rows in one batch.");
    const result = await asUser((tx) =>
      importContacts(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, rows, options),
    );
    revalidatePath(listPath(subAccountId));
    return { ok: true, result };
  } catch (error) {
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error("import batch failed", error);
    return { ok: false, error: "Something went wrong importing this batch." };
  }
}

// ── Custom field definitions (admins) ───────────────────────────────────────────────

const fieldsPath = (subAccountId: string) => `${listPath(subAccountId)}/fields`;
const optionsFrom = (form: FormData) =>
  formText(form, "options")
    .split("\n")
    .map((o) => o.trim())
    .filter(Boolean);

async function requireFieldManager(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change custom fields.");
  return ctx;
}

export async function createCustomFieldAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireFieldManager(subAccountId);
    await asUser((tx) =>
      createCustomField(tx, { agencyId: ctx.agency.id, subAccountId }, {
        object: formText(form, "object") === "opportunity" ? "opportunity" : "contact",
        label: formText(form, "label"),
        type: formText(form, "type") as "text",
        options: optionsFrom(form),
        folder: formText(form, "folder"),
        placeholder: formText(form, "placeholder"),
      }),
    );
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Field added." };
  });
}

export async function updateCustomFieldAction(subAccountId: string, fieldId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) =>
      updateCustomField(tx, subAccountId, fieldId, {
        label: formText(form, "label"),
        options: optionsFrom(form),
        folder: formText(form, "folder"),
        placeholder: formText(form, "placeholder"),
      }),
    );
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Field saved." };
  });
}

export async function deleteCustomFieldAction(subAccountId: string, fieldId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => deleteCustomField(tx, subAccountId, fieldId));
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Field deleted." };
  });
}

/** One-off: phone numbers saved without a country code become +91… (preview first, then apply). */
export async function normalizePhonesAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can do this.");
    const apply = formText(form, "mode") === "apply";
    const r = await asUser((tx) => normalizeContactPhones(tx, subAccountId, { apply }));
    if (apply) revalidatePath(`/s/${subAccountId}/contacts`);
    const example = r.sample[0] ? ` For example ${r.sample[0].from} → ${r.sample[0].to}.` : "";
    return {
      message: apply
        ? `Updated ${r.changed} number${r.changed === 1 ? "" : "s"}.${r.left ? ` ${r.left} couldn't be read and were left as they are.` : ""}`
        : `${r.changed} of ${r.checked} number${r.checked === 1 ? "" : "s"} without a country code can be fixed.${example}${r.left ? ` ${r.left} can't be read and would be left as they are.` : ""}`,
    };
  }, "normalizePhones");
}
