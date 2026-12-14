import { customFieldDefinitions, customFieldGroups, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  ANSWER_FIELD_TYPES,
  answerToCustomValue,
  createAgency,
  createContact,
  createCustomField,
  createCustomFieldGroup,
  createForm,
  createSubAccount,
  deleteCustomField,
  deleteCustomFieldGroup,
  fieldSections,
  getContact,
  getForm,
  getPublicForm,
  listCustomFieldGroups,
  listCustomFields,
  moveCustomField,
  moveCustomFieldGroup,
  moveCustomFields,
  newField,
  parseCustomValues,
  renameCustomFieldGroup,
  reorderCustomFieldGroups,
  saveForm,
  submitForm,
  updateCustomField,
  visibleFieldSections,
  type CustomFieldDef,
  type CustomFieldGroup,
} from "../src";

let t: TestDb;
let owner: string;
let member: string;
let builder: string;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const scope = () => ({ agencyId, subAccountId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  builder = await t.createUser("builder@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] },
    // Can build forms (funnels) but not change custom fields.
    { subAccountId, agencyId, userId: builder, role: "user", modules: ["funnels", "contacts"] },
  ]);
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("custom field groups", () => {
  it("every client account starts with Qualifying details and Tracking details", async () => {
    const groups = await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId));
    expect(groups.map((g) => [g.name, g.kind, g.systemKey])).toEqual([
      ["Qualifying details", "system", "qualifying"],
      ["Tracking details", "system", "tracking"],
    ]);
    expect(await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId, "opportunity"))).toEqual([]);
  });

  it("create, rename, reorder and delete; deleting moves its fields to Ungrouped", async () => {
    const clinic = await as(owner, (tx) => createCustomFieldGroup(tx, scope(), { name: "Clinic" }));
    await expect(as(owner, (tx) => createCustomFieldGroup(tx, scope(), { name: "clinic" }))).rejects.toThrow("already exists");
    await expect(as(owner, (tx) => createCustomFieldGroup(tx, scope(), { name: "x".repeat(41) }))).rejects.toThrow("40");
    await expect(as(member, (tx) => createCustomFieldGroup(tx, scope(), { name: "Mine" }))).rejects.toThrow("Only admins");

    await as(owner, (tx) => renameCustomFieldGroup(tx, subAccountId, clinic, "Clinic visit"));
    const fieldId = await as(owner, (tx) => createCustomField(tx, scope(), { label: "Chair", type: "text", groupId: clinic }));
    expect((await as(owner, (tx) => listCustomFields(tx, subAccountId))).find((f) => f.id === fieldId)).toMatchObject({ groupId: clinic, folder: "Clinic visit" });

    const groups = await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId));
    const qual = groups.find((g) => g.systemKey === "qualifying")!;
    await expect(as(owner, (tx) => renameCustomFieldGroup(tx, subAccountId, qual.id, "Qualifying"))).rejects.toThrow("System groups");
    await expect(as(owner, (tx) => deleteCustomFieldGroup(tx, subAccountId, qual.id))).rejects.toThrow("System groups");

    // Move the new group to the top, then put it back at the end.
    await as(owner, (tx) => reorderCustomFieldGroups(tx, subAccountId, "contact", [clinic, ...groups.filter((g) => g.id !== clinic).map((g) => g.id)]));
    expect((await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId)))[0]!.id).toBe(clinic);
    await expect(as(owner, (tx) => reorderCustomFieldGroups(tx, subAccountId, "contact", [clinic]))).rejects.toThrow("Refresh");
    await as(owner, (tx) => moveCustomFieldGroup(tx, subAccountId, "contact", clinic, "down"));
    expect((await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId))).map((g) => g.name)).toEqual(["Qualifying details", "Clinic visit", "Tracking details"]);

    await as(owner, (tx) => deleteCustomFieldGroup(tx, subAccountId, clinic));
    expect((await as(owner, (tx) => listCustomFields(tx, subAccountId))).find((f) => f.id === fieldId)).toMatchObject({ groupId: null, folder: null });
    await as(owner, (tx) => deleteCustomField(tx, subAccountId, fieldId));
  });

  it("bulk move and reorder fields inside a group", async () => {
    const g = await as(owner, (tx) => createCustomFieldGroup(tx, scope(), { name: "Budget" }));
    const ids: string[] = [];
    for (const label of ["Amount", "Timeline", "Decision maker"]) ids.push(await as(owner, (tx) => createCustomField(tx, scope(), { label, type: "text" })));
    await expect(as(member, (tx) => moveCustomFields(tx, subAccountId, ids, g))).rejects.toThrow("Only admins");
    await as(owner, (tx) => moveCustomFields(tx, subAccountId, ids, g));
    let fields = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(fields.filter((f) => f.groupId === g).map((f) => f.label)).toEqual(["Amount", "Timeline", "Decision maker"]);
    // A field from another account's group, or a deal group, is refused.
    const dealGroup = await as(owner, (tx) => createCustomFieldGroup(tx, scope(), { object: "opportunity", name: "Deal" }));
    await expect(as(owner, (tx) => moveCustomFields(tx, subAccountId, ids, dealGroup))).rejects.toThrow("no longer exists");
    await expect(as(owner, (tx) => updateCustomField(tx, subAccountId, ids[0]!, { label: "Amount", groupId: dealGroup }))).rejects.toThrow("no longer exists");

    await as(owner, (tx) => moveCustomField(tx, subAccountId, fields, ids[2]!, "up"));
    fields = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(fields.filter((f) => f.groupId === g).sort((a, b) => a.position - b.position).map((f) => f.label)).toEqual(["Amount", "Decision maker", "Timeline"]);

    // Back to Ungrouped.
    await as(owner, (tx) => moveCustomFields(tx, subAccountId, [ids[0]!], null));
    fields = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(fields.find((f) => f.id === ids[0])).toMatchObject({ groupId: null, folder: null });
  });

  it("the migration turns folders into groups (and older code writing folder still lands in a group)", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Legacy Clinic" }));
    // Fields as they were before groups: folder text only (the sync trigger is switched off to imitate old rows).
    await t.admin.execute(sql`alter table public.custom_field_definitions disable trigger group_sync`);
    await t.admin.insert(customFieldDefinitions).values([
      { agencyId, subAccountId: other, key: "budget", label: "Budget", folder: "Qualification", position: 0 },
      { agencyId, subAccountId: other, key: "timeline", label: "Timeline", folder: "qualification ", position: 1 },
      { agencyId, subAccountId: other, key: "insurer", label: "Insurer", folder: "Insurance", position: 2 },
      { agencyId, subAccountId: other, key: "notes", label: "Notes", position: 3 },
    ]);
    await t.admin.execute(sql`alter table public.custom_field_definitions enable trigger group_sync`);
    // Run the migration's backfill statements again.
    const migration = await readFile(new URL("../../db/migrations/0163_custom_field_groups_fns.sql", import.meta.url), "utf8");
    const statements = migration.split("--> statement-breakpoint").map((s) => s.trim());
    const backfill = statements.filter((s) => s.includes("SELECT agency_id, sub_account_id, object, name, 1 + row_number()") || s.startsWith("UPDATE public.custom_field_definitions d SET group_id"));
    expect(backfill).toHaveLength(2);
    for (const s of backfill) await t.admin.execute(sql.raw(s.replace(/^--.*$/gm, "")));

    const groups = await as(owner, (tx) => listCustomFieldGroups(tx, other));
    expect(groups.map((g) => g.name)).toEqual(["Qualifying details", "Tracking details", "Qualification", "Insurance"]);
    const fields = (await as(owner, (tx) => listCustomFields(tx, other))).filter((f) => !f.isSystem); // not the tracking fields (T4)
    const byKey = Object.fromEntries(fields.map((f) => [f.key, groups.find((g) => g.id === f.groupId)?.name ?? null]));
    expect(byKey).toEqual({ budget: "Qualification", timeline: "Qualification", insurer: "Insurance", notes: null });

    // Older code that still sends folder text gets the group of that name.
    await as(owner, (tx) =>
      tx.insert(customFieldDefinitions).values({ agencyId, subAccountId: other, key: "referrer", label: "Referrer", folder: "Referral" }),
    );
    const [ref] = await t.admin.select({ groupId: customFieldDefinitions.groupId }).from(customFieldDefinitions).where(and(eq(customFieldDefinitions.subAccountId, other), eq(customFieldDefinitions.key, "referrer")));
    const [refGroup] = await t.admin.select({ name: customFieldGroups.name }).from(customFieldGroups).where(eq(customFieldGroups.id, ref!.groupId!));
    expect(refGroup!.name).toBe("Referral");
  });

  it("system fields can't be deleted; read-only fields are skipped when people type values in", async () => {
    // The tracking fields (T4) are seeded system fields in the Tracking details group.
    const tracking = (await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId))).find((g) => g.systemKey === "tracking")!;
    const [sys] = await t.admin
      .select({ id: customFieldDefinitions.id, groupId: customFieldDefinitions.groupId })
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.key, "first_utm_source")));
    expect(sys!.groupId).toBe(tracking.id);
    await expect(as(owner, (tx) => deleteCustomField(tx, subAccountId, sys!.id))).rejects.toThrow("made by the app");
    const defs = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(parseCustomValues(defs, { first_utm_source: "hacked", amount: "5L" }).set).toEqual({ amount: "5L" });
  });
});

describe("contact sections", () => {
  const def = (key: string, groupId: string | null, position: number, type: CustomFieldDef["type"] = "text"): CustomFieldDef => ({
    id: key, object: "contact", key, label: key.replace(/_/g, " "), type, options: [], groupId, folder: null, placeholder: null, position, isSystem: false, readOnly: false,
  });
  const group = (id: string, name: string, position: number): CustomFieldGroup => ({ id, object: "contact", name, position, kind: "user", systemKey: null });

  it("one section per group in group order, then Ungrouped; hide empty and search", () => {
    const groups = [group("b", "Budget", 1), group("q", "Qualifying details", 0), group("e", "Empty", 2)];
    const defs = [def("amount", "b", 5), def("timeline", "b", 2), def("goal", "q", 9), def("stray", null, 1), def("lost_group", "gone", 0), def("vip", "q", 10, "checkbox")];
    const sections = fieldSections(defs, groups);
    expect(sections.map((s) => [s.group?.name ?? "Ungrouped", s.fields.map((f) => f.key)])).toEqual([
      ["Qualifying details", ["goal", "vip"]],
      ["Budget", ["timeline", "amount"]],
      ["Empty", []],
      ["Ungrouped", ["lost_group", "stray"]],
    ]);
    const values = { amount: 50000, goal: "", vip: false, stray: "x" };
    expect(visibleFieldSections(sections, values, { hideEmpty: true }).map((s) => [s.group?.name ?? "Ungrouped", s.fields.map((f) => f.key)])).toEqual([
      ["Budget", ["amount"]],
      ["Ungrouped", ["stray"]],
    ]);
    expect(visibleFieldSections(sections, values, { search: "time" }).flatMap((s) => s.fields.map((f) => f.key))).toEqual(["timeline"]);
    // Search matches values and group names too.
    expect(visibleFieldSections(sections, values, { search: "50000" }).flatMap((s) => s.fields.map((f) => f.key))).toEqual(["amount"]);
    expect(visibleFieldSections(sections, values, { search: "qualifying" }).flatMap((s) => s.fields.map((f) => f.key))).toEqual(["goal", "vip"]);
  });
});

describe("forms: save answers on the contact", () => {
  it("maps each question type to its field type", () => {
    expect(ANSWER_FIELD_TYPES).toEqual({ text: "text", textarea: "textarea", select: "select", radio: "radio", checkboxes: "multi_select", date: "date", number: "number", rating: "number" });
    for (const kind of ["consent", "hidden", "heading", "page_break", "custom", "email", "phone", "first_name"] as const) expect(ANSWER_FIELD_TYPES[kind]).toBeUndefined();
    expect(answerToCustomValue({ type: "multi_select" }, ["Implants, crowns", "Braces"])).toEqual(["Implants, crowns", "Braces"]);
    expect(answerToCustomValue({ type: "number" }, "1,50,000")).toBe(150000);
    expect(answerToCustomValue({ type: "date" }, "2026-12-25")).toBe("2026-12-25");
    expect(answerToCustomValue({ type: "text" }, "  ")).toBeNull();
  });

  it("makes the fields once in a group named after the form, keeps them when questions are renamed, and stores answers there", async () => {
    // A form builder who can't change custom fields can still save (the fields are made through the database function).
    const formId = await as(builder, (tx) => createForm(tx, { agencyId, subAccountId, userId: builder }, "Free consultation"));
    const created = (await as(builder, (tx) => getForm(tx, subAccountId, formId)))!;
    expect(created.settings.saveAnswers).toBe(true);
    const settings = { ...created.settings, validateLeads: false }; // example.com takes no mail
    // The default form's long answer is mapped as soon as the form is made.
    expect(created.fields.find((f) => f.kind === "textarea")!.customFieldKey).toBeTruthy();

    const fields = [
      { ...newField("first_name", "name"), required: true },
      { ...newField("email", "email"), required: true },
      { ...newField("text", "goal"), label: "Your main goal" },
      { ...newField("textarea", "story"), label: "Tell us more" },
      { ...newField("select", "budget"), label: "Monthly budget", options: ["Under 50k", "50k+"] },
      { ...newField("radio", "when"), label: "When can you start?", options: ["Now", "Later"] },
      { ...newField("checkboxes", "services"), label: "Services", options: ["Implants, crowns", "Braces"] },
      { ...newField("date", "visit"), label: "Preferred visit date" },
      { ...newField("number", "age"), label: "Age" },
      { ...newField("consent", "ok"), label: "I agree" },
      { ...newField("hidden", "src"), label: "Campaign", param: "utm_campaign" },
    ];
    const saved = await as(builder, (tx) => saveForm(tx, subAccountId, formId, { name: "Free consultation", fields, settings }));
    const keyOf = (id: string) => saved.find((f) => f.id === id)!.customFieldKey;
    expect(keyOf("ok")).toBeNull();
    expect(keyOf("src")).toBeNull();
    expect(keyOf("name")).toBeNull();

    const groups = await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId));
    const formGroup = groups.find((g) => g.name === "Free consultation")!;
    expect(formGroup.kind).toBe("user");
    const defs = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    const typeOf = (id: string) => defs.find((d) => d.key === keyOf(id))!;
    expect(["goal", "story", "budget", "when", "services", "visit", "age"].map((id) => [typeOf(id).type, typeOf(id).groupId === formGroup.id])).toEqual([
      ["text", true],
      ["textarea", true],
      ["select", true],
      ["radio", true],
      ["multi_select", true],
      ["date", true],
      ["number", true],
    ]);
    expect(typeOf("services").options).toEqual(["Implants, crowns", "Braces"]);

    // Saving again (and renaming a question, adding a choice) makes nothing new and keeps the mapping.
    const before = defs.length;
    const renamed = saved.map((f) => (f.id === "goal" ? { ...f, label: "What do you want most?" } : f.id === "budget" ? { ...f, options: [...f.options, "1L+"] } : f));
    const again = await as(builder, (tx) => saveForm(tx, subAccountId, formId, { name: "Free consultation", fields: renamed, settings }));
    expect(again.find((f) => f.id === "goal")!.customFieldKey).toBe(keyOf("goal"));
    const after = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(after).toHaveLength(before);
    expect(after.find((d) => d.key === keyOf("budget"))!.options).toEqual(["Under 50k", "50k+", "1L+"]);
    // The renamed question's field takes the new wording, so the contact shows the question as it reads now.
    expect(after.find((d) => d.key === keyOf("goal"))!.label).toBe("What do you want most?");
    expect(after.find((d) => d.key === keyOf("story"))!.label).toBe("Tell us more");

    // A visitor's answers land in those fields.
    const pub = (await visitor((tx) => getPublicForm(tx, formId)))!;
    expect(pub.customDefs.map((d) => d.key).sort()).toEqual(again.filter((f) => f.customFieldKey && f.kind !== "custom").map((f) => f.customFieldKey!).sort());
    await visitor((tx) =>
      submitForm(
        tx,
        formId,
        { name: "Asha", email: "asha@example.com", goal: "Whiter teeth", story: "Line 1\nLine 2", budget: "1L+", when: "Now", services: ["Implants, crowns", "Braces"], visit: "2026-12-24", age: "34", ok: "yes" },
        {},
      ),
    );
    const contact = await as(owner, async (tx) => {
      const [row] = await tx.execute<{ id: string }>(sql`select id from public.contacts where email = 'asha@example.com'`);
      return getContact(tx, subAccountId, row!.id);
    });
    expect(contact!.customFields).toEqual({
      [keyOf("goal")!]: "Whiter teeth",
      [keyOf("story")!]: "Line 1\nLine 2",
      [keyOf("budget")!]: "1L+",
      [keyOf("when")!]: "Now",
      [keyOf("services")!]: ["Implants, crowns", "Braces"],
      [keyOf("visit")!]: "2026-12-24",
      [keyOf("age")!]: 34,
    });

    // An old "off" setting is ignored: every form saves its answers on the contact.
    await as(builder, (tx) => saveForm(tx, subAccountId, formId, { name: "Free consultation", fields: again, settings: { ...settings, saveAnswers: false } }));
    await visitor((tx) => submitForm(tx, formId, { name: "Ravi", email: "ravi@example.com", goal: "Braces" }, {}));
    const ravi = await as(owner, async (tx) => {
      const [row] = await tx.execute<{ id: string }>(sql`select id from public.contacts where email = 'ravi@example.com'`);
      return getContact(tx, subAccountId, row!.id);
    });
    expect(ravi!.customFields).toEqual({ [keyOf("goal")!]: "Braces" });
  });

  it("can save into Qualifying details; two forms asking the same question share the field", async () => {
    const qual = (await as(owner, (tx) => listCustomFieldGroups(tx, subAccountId))).find((g) => g.systemKey === "qualifying")!;
    const fields = [{ ...newField("email", "email"), required: true }, { ...newField("radio", "q1"), label: "Are you the decision maker?", options: ["Yes", "No"] }];
    const one = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Webinar A", { fields, settings: { answersGroup: "qualifying" } }));
    const two = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Webinar B", { fields, settings: { answersGroup: "qualifying" } }));
    const k1 = (await as(owner, (tx) => getForm(tx, subAccountId, one)))!.fields[1]!.customFieldKey;
    const k2 = (await as(owner, (tx) => getForm(tx, subAccountId, two)))!.fields[1]!.customFieldKey;
    expect(k1).toBe("are_you_the_decision_maker");
    expect(k2).toBe(k1);
    const d = (await as(owner, (tx) => listCustomFields(tx, subAccountId))).find((f) => f.key === k1)!;
    expect(d.groupId).toBe(qual.id);
    // Same name, different type: a separate field (key and label kept unique).
    const three = await as(owner, (tx) =>
      createForm(tx, { agencyId, subAccountId, userId: owner }, "Webinar C", { fields: [fields[0]!, { ...newField("text", "q1"), label: "Are you the decision maker?" }], settings: { answersGroup: "qualifying" } }),
    );
    const k3 = (await as(owner, (tx) => getForm(tx, subAccountId, three)))!.fields[1]!.customFieldKey;
    expect(k3).toBe("are_you_the_decision_maker_2");
    expect((await as(owner, (tx) => listCustomFields(tx, subAccountId))).find((f) => f.key === k3)!.label).toBe("Are you the decision maker? (2)");
    // Renaming a shared question leaves the shared field as it is (the other form still asks it that way); saving a
    // form whose field had to get " (2)" doesn't rename it onto the other field's label either.
    const a = (await as(owner, (tx) => getForm(tx, subAccountId, one)))!;
    await as(owner, (tx) => saveForm(tx, subAccountId, one, { name: a.name, fields: a.fields.map((f) => (f.id === "q1" ? { ...f, label: "Do you decide?" } : f)), settings: { ...a.settings, validateLeads: false } }));
    const c = (await as(owner, (tx) => getForm(tx, subAccountId, three)))!;
    await as(owner, (tx) => saveForm(tx, subAccountId, three, { name: c.name, fields: c.fields, settings: { ...c.settings, validateLeads: false } }));
    const labels = await as(owner, (tx) => listCustomFields(tx, subAccountId));
    expect(labels.find((f) => f.key === k1)!.label).toBe("Are you the decision maker?");
    expect(labels.find((f) => f.key === k3)!.label).toBe("Are you the decision maker? (2)");
    // Existing contacts are unaffected by any of this.
    await as(owner, (tx) => createContact(tx, { ...scope(), userId: owner }, { firstName: "Old" }));
  });

  it("people outside the account can't make fields through a form", async () => {
    const outsider = await t.createUser("outsider@example.com");
    const formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Private", { fields: [], settings: {} }));
    const err = await withUser(t.admin, { sub: outsider }, (tx) =>
      tx.execute(sql`select app.form_answer_fields(${formId}::uuid, ${JSON.stringify([{ id: "x", label: "X", type: "text", options: [], key: null }])}::jsonb, 'form')`),
    ).catch((e) => e);
    expect(String(err?.cause?.code ?? err?.code)).toBe("42501");
  });
});
