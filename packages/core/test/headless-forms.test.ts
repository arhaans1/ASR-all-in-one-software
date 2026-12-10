import { contacts, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  checkHeadlessField,
  createAgency,
  createForm,
  createSubAccount,
  formsScript,
  formSteps,
  getForm,
  getPublicForm,
  headlessFormValues,
  HeadlessValidationError,
  listSubmissions,
  newField,
  safeFormCss,
  saveForm,
  submitHeadlessForm,
  usesFormsScript,
  type FormField,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

const FIELDS: FormField[] = [
  { ...newField("first_name", "fn"), required: true },
  { ...newField("last_name", "ln") },
  { ...newField("email", "em"), required: true },
  { ...newField("phone", "ph") },
  { ...newField("radio", "budget"), label: "What's your budget?", options: ["Under 1L", "1L+"], required: true },
  { ...newField("checkboxes", "topics"), label: "Topics", options: ["Ads", "Funnels", "Email"] },
  { ...newField("consent", "ok"), required: true },
  { ...newField("hidden", "cp"), label: "Coupon", param: "coupon" },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Apply"));
  const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
  await as((tx) => saveForm(tx, subAccountId, formId, { name: "Apply", fields: FIELDS, settings: { ...form.settings, tags: ["applied"], redirectUrl: "https://example.com/thanks" } }));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("headless forms: input names to fields", () => {
  it("matches ids, contact names, labels and link parameters; splits the full name; reads the phone country", () => {
    const form = { fields: FIELDS };
    const { values, names, extras } = headlessFormValues(form, {
      full_name: "Ravi Kumar Shah",
      "Email-Address": "ravi@example.org",
      whatsapp: "98765 43210",
      whatsapp_country: "in",
      whats_your_budget: "1L+",
      topics: "Ads, Email",
      ok: "on",
      coupon: "SAVE10",
      utm_source: "fb",
      _hp: "",
      city: "Pune",
    });
    expect(values).toMatchObject({ fn: "Ravi", ln: "Kumar Shah", em: "ravi@example.org", ph: "98765 43210", ph__country: "IN", budget: "1L+", topics: ["Ads", "Email"], ok: "yes", cp: "SAVE10" });
    expect(names.em).toBe("Email-Address");
    // Tracking keys are tracking, "_" inputs are controls, anything else is kept with the submission.
    expect(extras).toEqual({ city: "Pune" });
    expect(headlessFormValues(form, { ok: "no" }).values.ok).toBe("");
    expect(headlessFormValues(form, { consent: "on" }).values.ok).toBe("yes");
    // Without a last name field the whole name is the first name.
    expect(headlessFormValues({ fields: [FIELDS[0]!, FIELDS[2]!] }, { name: "Ravi Kumar" }).values.fn).toBe("Ravi Kumar");
  });
});

describe("headless forms: submitting", () => {
  it("creates the contact with tags and tracking, keeps extras, and returns the redirect and Meta event", async () => {
    const r = await anon((tx) =>
      submitHeadlessForm(tx, formId, { name: "Asha Rao", email: "asha@example.org", phone: "98765 43210", phone_country: "IN", whats_your_budget: "Under 1L", ok: "yes", city: "Mumbai" }, { page: "https://lp.example.org/" }, {}, { utm_source: "ig", visitor_id: "6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60", event_id: "evt-headless-1" }),
    );
    expect(r).toMatchObject({ redirectUrl: "https://example.com/thanks", metaEvent: "Lead" });
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.email, "asha@example.org"));
    expect(c).toMatchObject({ firstName: "Asha", lastName: "Rao" });
    expect(c!.tags).toContain("applied");
    expect((c!.customFields as Record<string, string>).utm_source).toBe("ig");
    const [sub] = await as((tx) => listSubmissions(tx, subAccountId, formId));
    expect(sub!.meta).toMatchObject({ page: "https://lp.example.org/", x_city: "Mumbai" });
  });

  it("puts errors back on the visitor's input names", async () => {
    const err = await anon((tx) => submitHeadlessForm(tx, formId, { your_name: "", mail: "not-an-email", ok: "" }, {})).catch((e) => e);
    expect(err).toBeInstanceOf(HeadlessValidationError);
    const e = (err as HeadlessValidationError).fieldErrors;
    expect(e.mail).toBeTruthy();
    expect(e.ok).toBeTruthy();
    expect(Object.keys(e)).toContain("first_name");
    await expect(anon((tx) => submitHeadlessForm(tx, "00000000-0000-4000-8000-000000000000", { email: "x@example.org" }, {}))).rejects.toThrow(/isn't accepting/);
  });

  it("checks an email or phone input by name; other inputs pass", async () => {
    const form = (await anon((tx) => getPublicForm(tx, formId)))!;
    expect(await checkHeadlessField(form, "budget", "x", null)).toEqual({ ok: true });
    expect((await checkHeadlessField(form, "mobile", "12", "IN")).ok).toBe(false);
  });
});

describe("form design", () => {
  it("one question per screen: text blocks stay with the next question, hidden fields go first", () => {
    const fields = [newField("heading", "h"), { ...newField("email", "e") }, newField("page_break", "b"), newField("text", "t"), newField("hidden", "hid")];
    expect(formSteps(fields, {}).map((s) => s.fields.map((f) => f.id))).toEqual([["h", "e"], ["t", "hid"]]);
    expect(formSteps(fields, {}, "one_per_screen").map((s) => s.fields.map((f) => f.id))).toEqual([["hid", "h", "e"], ["t"]]);
  });

  it("custom CSS can't close its <style> element", () => {
    expect(safeFormCss(".asr-form{color:red}</style><script>alert(1)</script>")).not.toContain("<");
  });
});

describe("the forms script", () => {
  it("is valid JavaScript with the app's origin, and pages that need it are recognised", () => {
    const js = formsScript("https://crm.example.test/");
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain('"o":"https://crm.example.test"');
    expect(usesFormsScript('<button data-asr-popup="x">')).toBe(true);
    expect(usesFormsScript('<form data-asr-form="x">')).toBe(true);
    expect(usesFormsScript('<a href="#popup:6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60">')).toBe(true);
    expect(usesFormsScript('<a href="#popup">')).toBe(false);
  });

  it("listens to its own form frames inside a sandboxed HTML page (they post with origin \"null\"), and only to those", () => {
    const js = formsScript("https://crm.example.test/");
    expect(js).toContain("e.origin!==O&&e.origin!=='null'");
    // The message's window must be a frame the script made, whatever the origin.
    expect(js).toContain("fr.el.contentWindow!==e.source");
  });
});
