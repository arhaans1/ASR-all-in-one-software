import { customFieldDefinitions, customFieldGroups, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import { MANAGE_ONLY, type CustomFieldDef } from "./custom-fields";

export { fieldSections, visibleFieldSections, type CustomFieldGroup, type FieldSection } from "./custom-field-sections";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import type { CustomFieldGroup } from "./custom-field-sections";
import type { CustomFieldObject } from "./field-types";
import { ANSWER_FIELD_TYPES, type FormField, type FormSettings } from "./form-schema";

/**
 * Custom field groups: the headings custom fields show under on a contact (or deal), like GHL's
 * folders. Every client account has two system groups on contacts, "Qualifying details" (answers
 * from forms) and "Tracking details" (filled by the tracker; read-only fields); they can be moved
 * but not renamed or deleted. Deleting a group moves its fields to "Ungrouped". Who can manage
 * groups is the same as who can change custom fields (settings.edit), enforced by RLS.
 */

export const SYSTEM_GROUP_KEYS = { qualifying: "Qualifying details", tracking: "Tracking details" } as const;
const SYSTEM_GROUP = "System groups can't be renamed or deleted.";

export const groupNameInput = z.string().trim().min(1, "Give the group a name").max(40, "Keep group names under 40 characters");
const objectInput = z.enum(["contact", "opportunity"]);
const uuid = z.string().uuid();

const COLUMNS = {
  id: customFieldGroups.id,
  object: customFieldGroups.object,
  name: customFieldGroups.name,
  position: customFieldGroups.position,
  kind: customFieldGroups.kind,
  systemKey: customFieldGroups.systemKey,
};

function denied(error: unknown, message = MANAGE_ONLY): never {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  if (isUniqueViolation(error)) throw new UserFacingError("A group with that name already exists.");
  throw error;
}

export async function listCustomFieldGroups(tx: UserTx, subAccountId: string, object: CustomFieldObject = "contact"): Promise<CustomFieldGroup[]> {
  const rows = await tx
    .select(COLUMNS)
    .from(customFieldGroups)
    .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.object, object)))
    .orderBy(asc(customFieldGroups.position), asc(customFieldGroups.createdAt));
  return rows as CustomFieldGroup[];
}

export async function createCustomFieldGroup(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: { object?: CustomFieldObject; name: string },
): Promise<string> {
  const object = objectInput.parse(input.object ?? "contact");
  const name = groupNameInput.parse(input.name);
  try {
    const [{ top } = { top: null }] = await tx
      .select({ top: max(customFieldGroups.position) })
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.subAccountId, scope.subAccountId), eq(customFieldGroups.object, object)));
    const [row] = await tx
      .insert(customFieldGroups)
      .values({ ...scope, object, name, position: (top ?? -1) + 1 })
      .returning({ id: customFieldGroups.id });
    return row!.id;
  } catch (error) {
    denied(error);
  }
}

export async function renameCustomFieldGroup(tx: UserTx, subAccountId: string, groupId: string, name: string) {
  const clean = groupNameInput.parse(name);
  const [g] = await tx.select(COLUMNS).from(customFieldGroups).where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.id, uuid.parse(groupId))));
  if (!g) throw new UserFacingError("That group no longer exists.");
  if (g.kind === "system") throw new UserFacingError(SYSTEM_GROUP);
  try {
    const rows = await tx
      .update(customFieldGroups)
      .set({ name: clean })
      .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.id, g.id)))
      .returning({ id: customFieldGroups.id });
    if (!rows[0]) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    denied(error);
  }
}

/** Deletes a group; its fields move to Ungrouped (their values stay). */
export async function deleteCustomFieldGroup(tx: UserTx, subAccountId: string, groupId: string) {
  const [g] = await tx.select(COLUMNS).from(customFieldGroups).where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.id, uuid.parse(groupId))));
  if (!g) throw new UserFacingError("That group no longer exists.");
  if (g.kind === "system") throw new UserFacingError(SYSTEM_GROUP);
  try {
    const rows = await tx
      .delete(customFieldGroups)
      .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.id, g.id)))
      .returning({ id: customFieldGroups.id });
    if (!rows[0]) throw new UserFacingError(MANAGE_ONLY);
  } catch (error) {
    denied(error);
  }
}

/** Puts the groups in this order (every group of the object must be listed once). */
export async function reorderCustomFieldGroups(tx: UserTx, subAccountId: string, object: CustomFieldObject, groupIds: string[]) {
  const ids = z.array(uuid).max(200).parse(groupIds);
  const current = await listCustomFieldGroups(tx, subAccountId, object);
  if (ids.length !== current.length || new Set(ids).size !== ids.length || current.some((g) => !ids.includes(g.id))) {
    throw new UserFacingError("The groups changed while you were moving them. Refresh and try again.");
  }
  try {
    for (const [i, id] of ids.entries()) {
      const rows = await tx
        .update(customFieldGroups)
        .set({ position: i })
        .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.id, id)))
        .returning({ id: customFieldGroups.id });
      if (!rows[0]) throw new UserFacingError(MANAGE_ONLY);
    }
  } catch (error) {
    denied(error);
  }
}

/** Moves a group one place up or down. */
export async function moveCustomFieldGroup(tx: UserTx, subAccountId: string, object: CustomFieldObject, groupId: string, direction: "up" | "down") {
  const ids = (await listCustomFieldGroups(tx, subAccountId, object)).map((g) => g.id);
  const i = ids.indexOf(groupId);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  await reorderCustomFieldGroups(tx, subAccountId, object, ids);
}

/** Bulk move: puts the chosen fields in a group (null: Ungrouped), after the fields already there. */
export async function moveCustomFields(tx: UserTx, subAccountId: string, fieldIds: string[], groupId: string | null) {
  const ids = z.array(uuid).min(1, "Pick at least one field").max(500).parse(fieldIds);
  const fields = await tx
    .select({ id: customFieldDefinitions.id, object: customFieldDefinitions.object, position: customFieldDefinitions.position })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), inArray(customFieldDefinitions.id, ids)))
    .orderBy(asc(customFieldDefinitions.position));
  if (fields.length !== ids.length) throw new UserFacingError("Some of those fields no longer exist.");
  const object = fields[0]!.object;
  if (fields.some((f) => f.object !== object)) throw new UserFacingError("Move contact and deal fields separately.");
  const target = groupId ? uuid.parse(groupId) : null;
  if (target) {
    const [g] = await tx
      .select({ id: customFieldGroups.id })
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.subAccountId, subAccountId), eq(customFieldGroups.object, object), eq(customFieldGroups.id, target)));
    if (!g) throw new UserFacingError("That group no longer exists.");
  }
  try {
    const [{ top } = { top: null }] = await tx
      .select({ top: max(customFieldDefinitions.position) })
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.object, object)));
    let pos = (top ?? -1) + 1;
    for (const f of fields) {
      const rows = await tx
        .update(customFieldDefinitions)
        .set({ groupId: target, position: pos++ })
        .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, f.id)))
        .returning({ id: customFieldDefinitions.id });
      if (!rows[0]) throw new UserFacingError(MANAGE_ONLY);
    }
  } catch (error) {
    denied(error);
  }
}

/** Puts these fields (usually one group's) in this order; other fields keep their places. */
export async function reorderCustomFields(tx: UserTx, subAccountId: string, fieldIds: string[]) {
  const ids = z.array(uuid).min(1).max(500).parse(fieldIds);
  if (new Set(ids).size !== ids.length) throw new UserFacingError("A field is listed twice.");
  const fields = await tx
    .select({ id: customFieldDefinitions.id, position: customFieldDefinitions.position })
    .from(customFieldDefinitions)
    .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), inArray(customFieldDefinitions.id, ids)));
  if (fields.length !== ids.length) throw new UserFacingError("Some of those fields no longer exist.");
  // Reuse the slots these fields already had, so fields elsewhere don't move.
  const slots = fields.map((f) => f.position).sort((a, b) => a - b);
  for (let i = 1; i < slots.length; i++) if (slots[i]! <= slots[i - 1]!) slots[i] = slots[i - 1]! + 1;
  try {
    for (const [i, id] of ids.entries()) {
      const rows = await tx
        .update(customFieldDefinitions)
        .set({ position: slots[i]! })
        .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.id, id)))
        .returning({ id: customFieldDefinitions.id });
      if (!rows[0]) throw new UserFacingError(MANAGE_ONLY);
    }
  } catch (error) {
    denied(error);
  }
}

/** Moves a field one place up or down inside its group. */
export async function moveCustomField(tx: UserTx, subAccountId: string, fields: CustomFieldDef[], fieldId: string, direction: "up" | "down") {
  const field = fields.find((f) => f.id === fieldId);
  if (!field) throw new UserFacingError("That field no longer exists.");
  const siblings = fields.filter((f) => f.object === field.object && f.groupId === field.groupId).sort((a, b) => a.position - b.position);
  const ids = siblings.map((f) => f.id);
  const i = ids.indexOf(fieldId);
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  await reorderCustomFields(tx, subAccountId, ids);
}

// ── Forms: "Save answers on the contact" ────────────────────────────────────────────────

/**
 * Makes sure each question of a form that saves answers on the contact has its contact field: made
 * once (in the form's group, or Qualifying details), its key stored on the question as
 * `customFieldKey` so renaming the question keeps the mapping. Runs through `app.form_answer_fields`
 * so people who can edit forms but not custom fields can still save. Returns the fields with keys set.
 */
export async function mapFormAnswerFields(tx: UserTx, formId: string, fields: FormField[], settings: Pick<FormSettings, "answersGroup">): Promise<FormField[]> {
  // Every form saves its answers on the contact (the old "Save answers" switch is always on now).
  const questions = fields.filter((f) => ANSWER_FIELD_TYPES[f.kind]);
  if (!questions.length) return fields;
  const input = questions.map((f) => ({ id: f.id, label: f.label, type: ANSWER_FIELD_TYPES[f.kind], options: f.options, key: f.customFieldKey || null }));
  let map: Record<string, string>;
  try {
    const [r] = await tx.execute<{ m: Record<string, string> }>(
      sql`select app.form_answer_fields(${uuid.parse(formId)}::uuid, ${JSON.stringify(input)}::jsonb, ${settings.answersGroup}) as m`,
    );
    map = r?.m ?? {};
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to forms here.");
    throw error;
  }
  return fields.map((f) => (map[f.id] ? { ...f, customFieldKey: map[f.id]! } : f));
}
