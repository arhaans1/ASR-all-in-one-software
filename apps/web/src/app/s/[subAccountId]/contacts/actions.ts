"use server";

import {
  addNote,
  addToContact,
  setContactDnd,
  setLeadScore,
  bulkAddTag,
  bulkAddToPipeline,
  bulkDeleteContacts,
  bulkEnroll,
  createBroadcastForContacts,
  bulkRemoveTag,
  bulkSetDnd,
  bulkSetField,
  bulkSetOwner,
  canManage,
  cleanFilter,
  contactMergeOrder,
  createSmartList,
  deleteSmartList,
  matchingContactIds,
  mergeContacts,
  moveSmartList,
  updateSmartList,
  type ContactQuery,
  createContact,
  createCustomField,
  createCustomFieldGroup,
  deleteContact,
  deleteCustomField,
  deleteCustomFieldGroup,
  moveCustomField,
  moveCustomFieldGroup,
  moveCustomFields,
  renameCustomFieldGroup,
  reorderCustomFields,
  importContacts,
  normalizeContactPhones,
  IMPORT_BATCH_MAX,
  listCustomFields,
  parseCustomValues,
  updateContact,
  updateContactCustomFields,
  updateContactField,
  updateCustomField,
  UserFacingError,
  type CustomFieldDef,
  type ImportOptions,
  type ImportResult,
  type ImportRow,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { rawCustomValues } from "@/components/custom-field-input";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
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
  // "Merge", after the number or email turned out to be someone's: the details go onto that contact, which opens.
  const mergeInto = formText(form, "mergeInto");
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    await withDefs(subAccountId, async (tx, defs) => {
      if (mergeInto) await addToContact(tx, scope, mergeInto, contactFromForm(form), customFromForm(defs, form));
      else await createContact(tx, scope, contactFromForm(form), customFromForm(defs, form));
    });
    revalidatePath(listPath(subAccountId));
  });
  if (result?.ok && mergeInto) redirect(`${listPath(subAccountId)}/${mergeInto}`);
  return result;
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

/** From the confirm dialog on the contact page; goes back to the list once it's gone. */
export async function deleteContactAction(subAccountId: string, contactId: string, _: ActionState): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can delete contacts."); // admins and agency staff
    await asUser((tx) => deleteContact(tx, subAccountId, contactId));
  });
  if (!result?.ok) return result;
  revalidatePath(listPath(subAccountId));
  redirect(listPath(subAccountId));
}

export async function setContactDndAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const channels = form.getAll("dnd").map(String).filter((c): c is "email" | "whatsapp" => c === "email" || c === "whatsapp");
    await asUser((tx) => setContactDnd(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, channels));
  });
  if (result?.ok) revalidatePath(`${listPath(subAccountId)}/${contactId}`);
  return result;
}

export async function setLeadScoreAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const raw = formText(form, "score");
    if (!/^-?\d+$/.test(raw)) throw new UserFacingError("Enter a whole number for the lead score.");
    await asUser((tx) => setLeadScore(tx, subAccountId, contactId, Number(raw)));
  });
  if (result?.ok) revalidatePath(`${listPath(subAccountId)}/${contactId}`);
  return result;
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

/** The table's selection: ticked rows, or every contact matching the list's filters ("Select all matching"). */
export type BulkTarget = { ids: string[] } | { query: ContactQuery };

async function targetIds(tx: UserTx, subAccountId: string, target: BulkTarget): Promise<string[]> {
  if ("ids" in target) return target.ids;
  const tag = typeof target.query?.tag === "string" ? target.query.tag : undefined;
  return matchingContactIds(tx, subAccountId, { ...cleanFilter(target.query), ...(tag ? { tag } : {}) });
}

const people = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;

export async function bulkTagAction(subAccountId: string, target: BulkTarget, tag: string, mode: "add" | "remove"): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const n = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return ids.length ? (mode === "add" ? bulkAddTag : bulkRemoveTag)(tx, subAccountId, ids, tag) : 0;
    });
    revalidatePath(listPath(subAccountId));
    return { message: `${mode === "add" ? "Tagged" : "Untagged"} ${people(n)}.` };
  });
}

export async function bulkDeleteAction(subAccountId: string, target: BulkTarget): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can delete contacts.");
    const n = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return ids.length ? bulkDeleteContacts(tx, subAccountId, ids) : 0;
    });
    revalidatePath(listPath(subAccountId));
    return { message: `Deleted ${people(n)}.` };
  });
}

/** Assigns an owner (a person on the account's team), or clears it with null. */
export async function bulkOwnerAction(subAccountId: string, target: BulkTarget, userId: string | null): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const n = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return ids.length ? bulkSetOwner(tx, { agencyId: ctx.agency.id, subAccountId }, ids, userId) : 0;
    });
    revalidatePath(listPath(subAccountId));
    return { message: userId ? `Assigned ${people(n)}.` : `Removed the owner from ${people(n)}.` };
  });
}

/** Turns Do not disturb on or off on email, WhatsApp or both. */
export async function bulkDndAction(subAccountId: string, target: BulkTarget, channels: ("email" | "whatsapp")[], on: boolean): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const { n, total } = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return { n: ids.length ? await bulkSetDnd(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, ids, channels, on) : 0, total: ids.length };
    });
    revalidatePath(listPath(subAccountId));
    const same = total - n;
    return { message: `Do not disturb turned ${on ? "on" : "off"} for ${people(n)}.${same > 0 ? ` ${people(same)} already ${same === 1 ? "was" : "were"} like that.` : ""}` };
  });
}

/** "Update field": sets one field (Company, Source or a custom field) to a value on the contacts, or clears it with null. */
export async function bulkFieldAction(subAccountId: string, target: BulkTarget, field: string, value: string | null): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const { n, total } = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return { n: ids.length ? await bulkSetField(tx, subAccountId, ids, field, value) : 0, total: ids.length };
    });
    revalidatePath(listPath(subAccountId));
    const same = total - n;
    return { message: `${value === null ? "Cleared the field on" : "Updated"} ${people(n)}.${same > 0 ? ` ${people(same)} already ${same === 1 ? "was" : "were"} like that.` : ""}` };
  });
}

/** A new open deal in a stage for each contact; contacts with an open deal in that pipeline are skipped. */
export async function bulkPipelineAction(subAccountId: string, target: BulkTarget, stageId: string): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "opportunities");
    const { n, total } = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return { n: ids.length ? await bulkAddToPipeline(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, ids, stageId) : 0, total: ids.length };
    });
    revalidatePath(listPath(subAccountId));
    const skipped = total - n;
    return { message: `Added ${n.toLocaleString("en-IN")} ${n === 1 ? "deal" : "deals"}.${skipped > 0 ? ` ${people(skipped)} with an open deal in that pipeline were skipped.` : ""}` };
  });
}

/**
 * GHL's bulk "Send email / WhatsApp": a draft broadcast to exactly these contacts (up to 5,000), then the broadcast
 * editor to write the message and send or schedule it (docs/CONTACTS.md "Bulk actions").
 */
export async function bulkBroadcastAction(subAccountId: string, target: BulkTarget): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    id = await asUser(async (tx) => createBroadcastForContacts(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, await targetIds(tx, subAccountId, target)));
  });
  if (state?.error) return state;
  redirect(`/s/${subAccountId}/broadcasts/${id}`);
}

/** Starts an active automation for the contacts. Contacts already in it are skipped. */
export async function bulkEnrollAction(subAccountId: string, target: BulkTarget, workflowId: string): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const { n, total } = await asUser(async (tx) => {
      const ids = await targetIds(tx, subAccountId, target);
      return { n: ids.length ? await bulkEnroll(tx, workflowId, ids) : 0, total: ids.length };
    });
    revalidatePath(listPath(subAccountId));
    const skipped = total - n;
    return { message: `Added ${people(n)} to the automation.${skipped > 0 ? ` ${people(skipped)} already in it were skipped.` : ""}` };
  });
}

/** Merges duplicates into the contact to keep (docs/CONTACTS.md "Duplicates"). */
export async function mergeContactsAction(subAccountId: string, keepId: string, ids: string[]): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const n = await asUser((tx) => mergeContacts(tx, keepId, ids));
    revalidatePath(listPath(subAccountId));
    return { message: `Merged ${people(n)} into one.`, link: `${listPath(subAccountId)}/${keepId}` };
  });
}

/**
 * "Merge" on the contact page, when the number or email typed there is another contact's: the two become one, keeping the
 * one they sign in with (else who bought, has more courses, is older). A number typed is then saved on it.
 */
export async function mergeSameContactAction(subAccountId: string, contactId: string, otherId: string, phone: string | null): Promise<DataResult<{ contactId: string }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    const kept = await asUser(async (tx) => {
      const [keep, gone] = await contactMergeOrder(tx, [contactId, otherId]);
      if (!keep || !gone) throw new UserFacingError("One of these contacts no longer exists. Reload the page.");
      await mergeContacts(tx, keep, [gone]);
      if (phone) await updateContactField(tx, subAccountId, keep, "phone", phone);
      return keep;
    });
    revalidatePath(listPath(subAccountId));
    revalidatePath(`${listPath(subAccountId)}/${kept}`);
    return { contactId: kept };
  });
}

// ── Smart lists (saved filters) ─────────────────────────────────────────────────────

export async function createSmartListAction(subAccountId: string, name: string, filter: ContactQuery): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const id = await asUser((tx) => createSmartList(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, name, filter));
    revalidatePath(listPath(subAccountId));
    return { message: "Smart list saved.", link: `${listPath(subAccountId)}?list=${id}` };
  });
}

export async function updateSmartListAction(subAccountId: string, id: string, input: { name?: string; filter?: ContactQuery }): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => updateSmartList(tx, subAccountId, id, input));
    revalidatePath(listPath(subAccountId));
    return { message: input.filter ? "Smart list updated." : "Smart list renamed.", link: `${listPath(subAccountId)}?list=${id}` };
  });
}

export async function deleteSmartListAction(subAccountId: string, id: string): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteSmartList(tx, subAccountId, id));
    revalidatePath(listPath(subAccountId));
    return { message: "Smart list deleted.", link: listPath(subAccountId) };
  });
}

export async function moveSmartListAction(subAccountId: string, id: string, direction: "up" | "down"): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => moveSmartList(tx, subAccountId, id, direction));
    revalidatePath(listPath(subAccountId));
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
        groupId: formText(form, "groupId") || null,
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
        ...(form.has("groupId") ? { groupId: formText(form, "groupId") || null } : {}),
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

// ── Custom field groups (same people as custom fields) ──────────────────────────────────

const objectFrom = (v: string) => (v === "opportunity" ? "opportunity" : "contact");

export async function createCustomFieldGroupAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireFieldManager(subAccountId);
    await asUser((tx) => createCustomFieldGroup(tx, { agencyId: ctx.agency.id, subAccountId }, { object: objectFrom(formText(form, "object")), name: formText(form, "name") }));
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Group added." };
  });
}

export async function renameCustomFieldGroupAction(subAccountId: string, groupId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => renameCustomFieldGroup(tx, subAccountId, groupId, formText(form, "name")));
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Group renamed." };
  });
}

export async function deleteCustomFieldGroupAction(subAccountId: string, groupId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => deleteCustomFieldGroup(tx, subAccountId, groupId));
    revalidatePath(fieldsPath(subAccountId));
    return { message: "Group deleted. Its fields are now ungrouped." };
  });
}

export async function moveCustomFieldGroupAction(subAccountId: string, object: string, groupId: string, direction: "up" | "down"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => moveCustomFieldGroup(tx, subAccountId, objectFrom(object), groupId, direction === "up" ? "up" : "down"));
    revalidatePath(fieldsPath(subAccountId));
    return null;
  });
}

/** Bulk move: the chosen fields go into a group ("" = Ungrouped). */
export async function moveCustomFieldsAction(subAccountId: string, fieldIds: string[], groupId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => moveCustomFields(tx, subAccountId, fieldIds, groupId || null));
    revalidatePath(fieldsPath(subAccountId));
    return null;
  });
}

export async function moveCustomFieldAction(subAccountId: string, object: string, fieldId: string, direction: "up" | "down"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser(async (tx) => moveCustomField(tx, subAccountId, await listCustomFields(tx, subAccountId, objectFrom(object)), fieldId, direction === "up" ? "up" : "down"));
    revalidatePath(fieldsPath(subAccountId));
    return null;
  });
}

/** Drag and drop: one group's fields in their new order. */
export async function reorderCustomFieldsAction(subAccountId: string, fieldIds: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireFieldManager(subAccountId);
    await asUser((tx) => reorderCustomFields(tx, subAccountId, fieldIds));
    revalidatePath(fieldsPath(subAccountId));
    return null;
  });
}

/** One contact section's custom fields (the contact page saves each group on its own). */
export async function updateContactCustomFieldsAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const ok = await withDefs(subAccountId, (tx, defs) => updateContactCustomFields(tx, subAccountId, contactId, customFromForm(defs, form)));
    if (!ok) throw new UserFacingError("That contact no longer exists.");
    revalidatePath(`${listPath(subAccountId)}/${contactId}`);
    return { message: "Saved." };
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
