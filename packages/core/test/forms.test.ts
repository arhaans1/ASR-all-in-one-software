import { subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomField,
  createForm,
  createSubAccount,
  FormValidationError,
  getContact,
  getForm,
  getPublicForm,
  listContacts,
  listForms,
  listNotes,
  listSubmissions,
  newField,
  saveForm,
  setFormStatus,
  submitForm,
  visibleFields,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Treatment", type: "select", options: ["Implants", "Whitening"] }));
  formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("forms", () => {
  it("builds a form with custom fields, choices and show-if rules", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    expect(form.fields.map((f) => f.kind)).toEqual(["first_name", "email", "phone", "textarea"]);
    const fields = [
      { ...newField("first_name", "name"), required: true },
      { ...newField("email", "email"), required: true },
      { ...newField("custom", "treat"), label: "Treatment", customFieldKey: "treatment" },
      { ...newField("radio", "insured"), label: "Do you have insurance?", options: ["Yes", "No"], required: true },
      { ...newField("text", "insurer"), label: "Insurer", required: true, showIf: { fieldId: "insured", equals: "Yes" } },
      { ...newField("consent", "ok"), required: true },
      { ...newField("hidden", "src"), label: "Campaign", param: "utm_campaign" },
    ];
    await expect(as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Consultation", fields: [{ ...fields[4]!, showIf: { fieldId: "later", equals: "x" } }], settings: form.settings }))).rejects.toThrow("field above");
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Consultation", fields, settings: { ...form.settings, tags: ["consult"], redirectUrl: null } }));
    expect(visibleFields(fields, { insured: "No" }).map((f) => f.id)).not.toContain("insurer");
    expect(visibleFields(fields, { insured: "Yes" }).map((f) => f.id)).toContain("insurer");
  });

  it("validates like the visitor saw it, then creates the contact with tags, custom field and a note", async () => {
    const pub = (await visitor((tx) => getPublicForm(tx, formId)))!;
    expect(pub.customDefs).toEqual([expect.objectContaining({ key: "treatment", options: ["Implants", "Whitening"] })]);
    const err = await visitor((tx) => submitForm(tx, formId, { name: "Ravi", email: "nope", insured: "Yes", treat: "Braces" }, {})).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toMatchObject({ email: "Enter a valid email address.", insurer: "This field is required.", ok: "Please tick this box to continue." });
    expect(err.fieldErrors.treat).toBeDefined();

    // Insurer is hidden when the answer is "No", so it isn't required.
    const done = await visitor((tx) =>
      submitForm(tx, formId, { name: "Ravi", email: "Ravi@Example.com", treat: "Whitening", insured: "No", insurer: "ignored", ok: "yes", src: "diwali" }, { utm_source: "facebook", "bad key!": "x" }),
    );
    expect(done.successMessage).toContain("Thank you");
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "ravi" }));
    const ravi = (await as(owner, (tx) => getContact(tx, subAccountId, rows[0]!.id)))!;
    expect(ravi).toMatchObject({ firstName: "Ravi", email: "ravi@example.com", tags: ["consult"], customFields: { treatment: "Whitening" }, source: "Form: Consultation" });
    const notes = await as(owner, (tx) => listNotes(tx, subAccountId, ravi.id));
    expect(notes[0]!.body).toContain("Do you have insurance?: No");
    expect(notes[0]!.body).not.toContain("ignored");
    const [sub] = await as(owner, (tx) => listSubmissions(tx, subAccountId, formId));
    expect(sub!.meta).toEqual({ utm_source: "facebook" });
    expect(sub!.answers).toContainEqual({ label: "Campaign", value: "diwali" });
    expect((await as(owner, (tx) => listForms(tx, subAccountId)))[0]).toMatchObject({ submissions: 1 });
  });

  it("updates an existing contact instead of duplicating, and stops when paused", async () => {
    await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Asha", email: "asha@example.com", tags: ["vip"] }));
    await visitor((tx) => submitForm(tx, formId, { name: "Asha K", email: "ASHA@example.com", insured: "No", ok: "yes" }, {}));
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "asha" }));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tags.sort()).toEqual(["consult", "vip"]);
    await as(owner, (tx) => setFormStatus(tx, subAccountId, formId, "paused"));
    await expect(visitor((tx) => submitForm(tx, formId, { name: "X", email: "x@example.com", insured: "No", ok: "yes" }, {}))).rejects.toThrow("isn't accepting");
  });
});

void subAccountMembers;
