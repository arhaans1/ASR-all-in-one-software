import { subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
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
  getPublicForms,
  listContacts,
  listForms,
  listNotes,
  listSubmissions,
  newField,
  saveForm,
  setFormStatus,
  normalizeContactPhones,
  submitForm,
  visibleFields,
  availableSlots,
  bookAppointment,
  createCalendar,
  getCalendar,
  getPublicCalendar,
  updateCalendar,
  formSteps,
  missingInStep,
  runFormNotifications,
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
    await as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Consultation", fields, settings: { ...form.settings, tags: ["consult"], redirectUrl: null, saveAnswers: false } }));
    expect(visibleFields(fields, { insured: "No" }).map((f) => f.id)).not.toContain("insurer");
    expect(visibleFields(fields, { insured: "Yes" }).map((f) => f.id)).toContain("insurer");
  });

  it("validates like the visitor saw it, then creates the contact with tags, custom field and a note", async () => {
    await leadChecksOff(t.admin);
    const pub = (await visitor((tx) => getPublicForm(tx, formId)))!;
    // Every form also saves its questions' answers in their own contact fields (docs/FORMS.md).
    expect(pub.customDefs).toEqual(expect.arrayContaining([expect.objectContaining({ key: "treatment", options: ["Implants", "Whitening"] })]));
    expect(pub.customDefs.map((d) => d.label)).toEqual(expect.arrayContaining(["Do you have insurance?", "Insurer"]));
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
    // A hidden field for a tracking parameter isn't kept twice: its value goes to the tracking.
    expect(sub!.answers.map((a) => a.label)).not.toContain("Campaign");
    expect(sub!.tracking).toMatchObject({ utm_campaign: "diwali", first_utm_campaign: "diwali" });
    expect((await as(owner, (tx) => listForms(tx, subAccountId)))[0]).toMatchObject({ submissions: 1 });
  });

  it("disqualifies on a matching answer (only if the visitor saw that field): tags, message, and booking blocked", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    await expect(
      as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: form.name, fields: form.fields, settings: { ...form.settings, disqualify: { ...form.settings.disqualify, rules: [{ fieldId: "gone", equals: "x" }] } } })),
    ).rejects.toThrow("no longer exists");
    await as(owner, (tx) =>
      saveForm(tx, subAccountId, formId, {
        name: form.name,
        fields: form.fields,
        settings: { ...form.settings, disqualify: { rules: [{ fieldId: "insured", equals: "No" }, { fieldId: "insurer", equals: "Acme" }], tags: ["not-a-fit"], message: "Sorry, we only see insured patients.", redirectUrl: null } },
      }),
    );
    const out = await visitor((tx) => submitForm(tx, formId, { name: "Dev", email: "dev@example.com", insured: "No", insurer: "Acme", ok: "yes" }, {}));
    expect(out).toMatchObject({ disqualified: true, successMessage: "Sorry, we only see insured patients." });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "dev" }));
    expect(rows[0]!.tags.sort()).toEqual(["consult", "not-a-fit"]);
    const ok = await visitor((tx) => submitForm(tx, formId, { name: "Ana", email: "ana@example.com", insured: "Yes", insurer: "Star", ok: "yes" }, {}));
    expect(ok).toMatchObject({ disqualified: false });
    const subs = await as(owner, (tx) => listSubmissions(tx, subAccountId, formId));
    expect(subs.filter((x) => x.disqualified)).toHaveLength(1);

    // A calendar that blocks "not-a-fit" refuses Dev but takes Ana.
    const calId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consult"));
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calId)))!;
    const allDay = { start: "00:00", end: "23:30" };
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calId, { ...cal, minNoticeMinutes: 0, blockedTags: ["not-a-fit"], weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));
    const pub = (await visitor((tx) => getPublicCalendar(tx, calId)))!;
    const [s1, s2] = [...availableSlots(pub, []).values()].flat().slice(2);
    await expect(visitor((tx) => bookAppointment(tx, calId, { startsAt: s1!.toISOString(), name: "Dev", email: "DEV@example.com", phone: "", notes: "" }))).rejects.toThrow("contact us directly");
    await visitor((tx) => bookAppointment(tx, calId, { startsAt: s2!.toISOString(), name: "Ana", email: "ana@example.com", phone: "", notes: "" }));
  });

  it("updates an existing contact instead of duplicating, and stops when paused", async () => {
    await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Asha", email: "asha@example.com", tags: ["vip"] }));
    await visitor((tx) => submitForm(tx, formId, { name: "Asha K", email: "ASHA@example.com", insured: "Yes", insurer: "Star", ok: "yes" }, {}));
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "asha" }));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tags.sort()).toEqual(["consult", "vip"]);
    // One name field (no last-name field on the form): the full name is split into first and last.
    expect(rows[0]).toMatchObject({ firstName: "Asha", lastName: "K" });
    await as(owner, (tx) => setFormStatus(tx, subAccountId, formId, "paused"));
    await expect(visitor((tx) => submitForm(tx, formId, { name: "X", email: "x@example.com", insured: "No", ok: "yes" }, {}))).rejects.toThrow("isn't accepting");
  });

  it("stores phone numbers as +<country code><number>: India by default, another country when picked", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const fid = await as(owner, (tx) => createForm(tx, scope, "Callback"));
    await as(owner, (tx) => setFormStatus(tx, subAccountId, fid, "active"));
    await leadChecksOff(t.admin);
    const err = await visitor((tx) => submitForm(tx, fid, { f1: "Neha", f2: "neha@example.com", f3: "5876543210" }, {})).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors.f3).toContain("Indian mobile");
    await visitor((tx) => submitForm(tx, fid, { f1: "Neha", f2: "neha@example.com", f3: "098765 43210" }, {}));
    await visitor((tx) => submitForm(tx, fid, { f1: "Sam", f2: "sam@example.com", f3: "(201) 555-0123", f3__country: "US" }, {}));
    const neha = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "neha" }))).rows[0]!;
    const sam = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "sam" }))).rows[0]!;
    expect(neha.phone).toBe("+919876543210");
    expect(sam.phone).toBe("+12015550123");
    const subs = await as(owner, (tx) => listSubmissions(tx, subAccountId, fid));
    expect(subs.flatMap((x) => x.answers.filter((a: { label: string }) => a.label === "Phone").map((a: { value: string }) => a.value)).sort()).toEqual(["+12015550123", "+919876543210"]);
  });

  it("one-off clean-up: old numbers without a country code become +91…, spaced +numbers lose the spaces, others are left alone", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { contacts } = await import("@asr/db");
    const { sql } = await import("drizzle-orm");
    // Saved before numbers were written the standard way on every save (app.contact_identity).
    await t.admin.execute(sql`alter table public.contacts disable trigger contact_identity`);
    const ids = await Promise.all(
      ["098765 11111", "+1 201 555 0199", "12345"].map(async (phone, i) => {
        const id = (await as(owner, (tx) => createContact(tx, scope, { firstName: `Old${i}` }))).id;
        await t.admin.update(contacts).set({ phone }).where((await import("drizzle-orm")).eq(contacts.id, id));
        return id;
      }),
    );
    await t.admin.execute(sql`alter table public.contacts enable trigger contact_identity`);
    const dry = await as(owner, (tx) => normalizeContactPhones(tx, subAccountId, { apply: false }));
    expect(dry).toMatchObject({ changed: 2 });
    expect(dry.sample).toEqual(expect.arrayContaining([expect.objectContaining({ from: "098765 11111", to: "+919876511111" }), expect.objectContaining({ from: "+1 201 555 0199", to: "+12015550199" })]));
    await as(owner, (tx) => normalizeContactPhones(tx, subAccountId, { apply: true }));
    const after = await Promise.all(ids.map(async (id) => (await as(owner, (tx) => getContact(tx, subAccountId, id)))!.phone));
    expect(after).toEqual(["+919876511111", "+12015550199", "12345"]);
    // New contacts typed without a code are saved as +91 too.
    expect((await as(owner, (tx) => createContact(tx, scope, { firstName: "New", phone: "98765 22222" }))).phone).toBe("+919876522222");
    // …and typed with the code and spaces, without the spaces (forms and bookings match on the number).
    expect((await as(owner, (tx) => createContact(tx, scope, { firstName: "Spaced", phone: "+91 98765 33333" }))).phone).toBe("+919876533333");
  });
});

void subAccountMembers;

describe("several public forms in one query", () => {
  it("returns what one getPublicForm per id did, in order, once each, leaving out unknown and malformed ids", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const a = await as(owner, (tx) => createForm(tx, scope, "Batch A"));
    const b = await as(owner, (tx) => createForm(tx, scope, "Batch B"));
    const paused = await as(owner, (tx) => createForm(tx, scope, "Batch paused"));
    for (const id of [a, b]) await as(owner, (tx) => setFormStatus(tx, subAccountId, id, "active"));
    await as(owner, (tx) => setFormStatus(tx, subAccountId, paused, "paused"));
    const ids = [b, "not-an-id", paused, a, "00000000-0000-4000-8000-000000000000", b];
    const one = (await Promise.all([...new Set(ids)].map((id) => visitor((tx) => getPublicForm(tx, id))))).filter((f) => f !== null);
    const batch = await visitor((tx) => getPublicForms(tx, ids));
    expect(batch.map((f) => f.id)).toEqual([b, paused, a]);
    // updatedAt on a public form is the time it was read, so it's left out of the comparison.
    const same = (fs: typeof batch) => fs.map(({ updatedAt: _, ...f }) => f);
    expect(same(batch)).toEqual(same(one));
    expect(await visitor((tx) => getPublicForms(tx, []))).toEqual([]);
  });
});

describe("multi-step forms and team notifications", () => {
  it("splits a form into steps at each break (show-if still applies) and checks each step's required fields", () => {
    const fields = [
      { ...newField("first_name", "name"), required: true },
      { ...newField("email", "email"), required: true },
      { ...newField("page_break", "b1"), label: "About your visit" },
      { ...newField("radio", "insured"), label: "Insured?", options: ["Yes", "No"], required: true },
      { ...newField("text", "insurer"), label: "Insurer", required: true, showIf: { fieldId: "insured", equals: "Yes" } },
      { ...newField("page_break", "b2"), label: "" },
      { ...newField("consent", "ok"), required: true },
    ];
    const steps = formSteps(fields, { insured: "Yes" });
    expect(steps.map((st) => [st.title, st.fields.map((f) => f.id)])).toEqual([
      [null, ["name", "email"]],
      ["About your visit", ["insured", "insurer"]],
      [null, ["ok"]],
    ]);
    expect(formSteps(fields, { insured: "No" })[1]!.fields.map((f) => f.id)).toEqual(["insured"]);
    expect(missingInStep(steps[0]!, { name: "Asha" })).toEqual(["email"]);
    expect(missingInStep(steps[2]!, { ok: "no" })).toEqual(["ok"]);
    expect(formSteps([{ ...newField("email", "e") }], {})).toHaveLength(1);
  });

  it("emails each new response to the chosen team members (only people who can work in the account), once; visitors never see who", async () => {
    const outsider = await t.createUser("outsider@example.com");
    const fid = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Callback request"));
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, fid)))!;
    const fields = [{ ...newField("first_name", "name"), required: true }, { ...newField("page_break", "b") }, { ...newField("email", "email"), required: true }];
    await expect(as(owner, (tx) => saveForm(tx, subAccountId, fid, { name: "Callback request", fields, settings: { ...form.settings, notify: { userIds: [outsider] } } }))).rejects.toThrow(/team/);
    await as(owner, (tx) => saveForm(tx, subAccountId, fid, { name: "Callback request", fields, settings: { ...form.settings, notify: { userIds: [owner] } } }));
    expect((await visitor((tx) => getPublicForm(tx, fid)))!.settings.notify.userIds).toEqual([]);

    await leadChecksOff(t.admin);
    await visitor((tx) => submitForm(tx, fid, { name: "Kiran", email: "kiran@example.com" }, {}));
    const sent: { to: string; subject: string; text: string; brand?: { name: string } | null }[] = [];
    const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
    expect(await runFormNotifications(run, { send: async (m) => void sent.push(m), origin: "https://app.test" })).toEqual({ responses: 1, sent: 1 });
    expect(sent[0]).toMatchObject({ to: "owner@example.com", subject: "New response: Callback request (Smile Dental)" });
    expect(sent[0]!.text).toContain("First name: Kiran");
    // In the account's agency look (name; logo and colour when set).
    expect(sent[0]!.brand?.name).toBeTruthy();
    expect(sent[0]!.text).toMatch(/Open it: https:\/\/app\.test\/s\/.+\/contacts\//);
    // Each response once; forms without recipients aren't touched.
    expect(await runFormNotifications(run, { send: async (m) => void sent.push(m), origin: null })).toEqual({ responses: 0, sent: 0 });
    // People can't call the runner's function.
    await expect(as(owner, (tx) => tx.execute(`select * from app.form_notifications_due(5)` as never))).rejects.toThrow();
  });
});
