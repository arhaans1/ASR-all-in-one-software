import { contacts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  buildFormFields,
  createAgency,
  createCustomField,
  createFormFromSpec,
  createSubAccount,
  FORM_PURPOSE_EVENTS,
  formInputNames,
  getForm,
  headlessFormSnippet,
  listCustomFields,
  submitHeadlessForm,
  updateFormFromSpec,
} from "../src";
import { TEMPLATES } from "../src/funnel-templates";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  await as((tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "City", type: "text" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("buildFormFields / formInputNames", () => {
  it("passes a File upload question's limits through, and only on file questions", () => {
    const [cv, docs, text] = buildFormFields(
      [
        { kind: "file", label: "CV", maxMb: 5 },
        { kind: "file", label: "Reports", maxFiles: 3, fileTypes: ["pdf", "image", "pdf"] },
        { kind: "text", label: "Notes", maxFiles: 3, fileTypes: ["pdf"] },
      ],
      [],
    );
    expect(cv).toMatchObject({ kind: "file", maxMb: 5 });
    expect(cv!.maxFiles).toBeUndefined();
    expect(docs).toMatchObject({ maxFiles: 3, fileTypes: ["pdf", "image"] });
    expect(text!.maxFiles).toBeUndefined();
    expect(text!.fileTypes).toBeUndefined();
  });

  const defs = [
    { key: "city", label: "City", readOnly: false },
    { key: "utm_source", label: "UTM source", readOnly: true },
  ];

  it("gives readable ids and default labels, and the input name that fills each field", () => {
    const fields = buildFormFields(
      [
        { kind: "first_name", required: true },
        { kind: "email", required: true },
        { kind: "phone" },
        { kind: "custom", customFieldKey: "city" },
        { kind: "page_break", label: "About you" },
        { kind: "radio", label: "What's your budget?", options: ["Under 1L", "1L+"] },
        { kind: "hidden", param: "coupon" },
        { kind: "consent", required: true },
      ],
      defs,
    );
    expect(fields.slice(0, 3).map((f) => f.id)).toEqual(["first_name", "email", "phone"]);
    expect(fields[3]).toMatchObject({ kind: "custom", label: "City", customFieldKey: "city" });
    const names = formInputNames(fields);
    expect(names.map((n) => [n.kind, n.inputName])).toEqual([
      ["first_name", "first_name"],
      ["email", "email"],
      ["phone", "phone"],
      ["custom", "city"],
      ["radio", "whats_your_budget"],
      ["hidden", "coupon"],
      ["consent", "consent"],
    ]);
    expect(names[2]!.alsoAccepted).toContain("whatsapp");
    // A second email field can't use "email" (it fills the first): its id is the name.
    const two = buildFormFields([{ kind: "email" }, { kind: "email", label: "Email" }], defs);
    expect(formInputNames(two).map((n) => n.inputName)).toEqual(["email", two[1]!.id]);
    const html = headlessFormSnippet("form-1", fields, "Apply now");
    expect(html).toContain('<form data-asr-form="form-1">');
    expect(html).toContain('<input type="tel" name="phone" placeholder="Phone">');
    expect(html).toContain('<select name="whats_your_budget"><option>Under 1L</option><option>1L+</option></select>');
    expect(html).toContain('<input type="hidden" name="coupon">');
  });

  it("explains what's missing", () => {
    expect(() => buildFormFields([{ kind: "custom" }], defs)).toThrow(/needs customFieldKey/);
    expect(() => buildFormFields([{ kind: "custom", customFieldKey: "nope" }], defs)).toThrow(/no contact custom field with the key "nope"/);
    expect(() => buildFormFields([{ kind: "custom", customFieldKey: "utm_source" }], defs)).toThrow(/filled by the app/);
    expect(() => buildFormFields([{ kind: "hidden" }], defs)).toThrow(/needs param/);
    expect(() => buildFormFields([{ kind: "select", label: "Pick" }], defs)).toThrow(/Field 1 \("Pick"\): a select question needs options/);
  });
});

describe("createFormFromSpec / updateFormFromSpec", () => {
  it("creates a multi-step form whose input names a custom page can post, then updates it keeping fields", async () => {
    const form = await as((tx) =>
      createFormFromSpec(tx, scope(), {
        name: "Masterclass sign-up",
        fields: [
          { kind: "first_name", label: "Name", required: true },
          { kind: "email", required: true },
          { kind: "phone", label: "WhatsApp number" },
          { kind: "page_break", label: "A few questions" },
          { kind: "custom", customFieldKey: "city" },
          { kind: "select", label: "Your goal", options: ["More leads", "More sales"] },
        ],
        settings: { tags: ["masterclass"], redirectUrl: "https://example.com/thanks", metaEvent: "CompleteRegistration", submitLabel: "Save my seat" },
      }),
    );
    expect(form.settings).toMatchObject({ tags: ["masterclass"], redirectUrl: "https://example.com/thanks", metaEvent: "CompleteRegistration", submitLabel: "Save my seat", saveAnswers: true });
    // The question is saved on the contact: it got its own custom field, so its key is the input name.
    const goal = form.fields.find((f) => f.label === "Your goal")!;
    expect(goal.customFieldKey).toBeTruthy();
    expect((await as((tx) => listCustomFields(tx, subAccountId))).some((d) => d.key === goal.customFieldKey)).toBe(true);
    const names = Object.fromEntries(formInputNames(form.fields).map((n) => [n.label, n.inputName]));
    expect(names).toMatchObject({ Name: "first_name", Email: "email", "WhatsApp number": "phone", City: "city", "Your goal": goal.customFieldKey });

    await leadChecksOff(t.admin);
    await as((tx) => submitHeadlessForm(tx, form.id, { first_name: "Asha", email: "asha@example.com", phone: "+91 98765 43210", city: "Pune", [names["Your goal"]!]: "More sales" }, {}));
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.firstName, "Asha"));
    expect(c).toMatchObject({ email: "asha@example.com", tags: ["masterclass"] });
    expect(c!.customFields).toMatchObject({ city: "Pune", [goal.customFieldKey!]: "More sales" });

    // Update: rename, keep the goal question by id (its answers field stays), drop the phone, change one setting.
    const kept = form.fields.filter((f) => f.kind !== "phone").map((f) => ({ id: f.id, kind: f.kind, label: f.label, required: f.required, options: f.options, customFieldKey: f.kind === "custom" ? f.customFieldKey! : undefined }));
    const updated = await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { name: "Masterclass seats", fields: kept, settings: { submitLabel: "Book" } }));
    expect(updated.name).toBe("Masterclass seats");
    expect(updated.fields.some((f) => f.kind === "phone")).toBe(false);
    expect(updated.fields.find((f) => f.id === goal.id)!.customFieldKey).toBe(goal.customFieldKey);
    expect(updated.settings).toMatchObject({ submitLabel: "Book", tags: ["masterclass"], metaEvent: "CompleteRegistration" });
    // Settings alone leave the fields as they are.
    await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { redirectUrl: null } }));
    const again = (await as((tx) => getForm(tx, subAccountId, form.id)))!;
    expect(again.settings.redirectUrl).toBeNull();
    expect(again.fields.map((f) => f.id)).toEqual(updated.fields.map((f) => f.id));
  });

  it("sets the form's theme: only the keys given change, null clears one, bad values are refused", async () => {
    const form = await as((tx) =>
      createFormFromSpec(tx, scope(), { name: "Themed", fields: [{ kind: "email" }], settings: { theme: { preset: "dark", buttonBg: "#F4A300", font: "DM Sans", radius: 10 } } }),
    );
    expect(form.settings.theme).toEqual({ preset: "dark", matchPage: false, buttonBg: "#f4a300", font: "DM Sans", radius: 10 });
    const next = await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { theme: { matchPage: true, radius: null, text: "#ffffff" } } }));
    expect(next.settings.theme).toEqual({ preset: "dark", matchPage: true, buttonBg: "#f4a300", font: "DM Sans", text: "#ffffff" });
    await expect(as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { theme: { background: "red;}" } } }))).rejects.toThrow(/Theme: background/);
    await expect(as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { theme: { glow: true } } }))).rejects.toThrow(/Theme/);
    // The public form carries it (visitors' browsers render it).
    expect((await as((tx) => getForm(tx, subAccountId, form.id)))!.settings.theme.matchPage).toBe(true);
  });

  it("a form type sets its usual Meta event unless an event is given; Other keeps the event; templates' assessments are applications", async () => {
    const form = await as((tx) => createFormFromSpec(tx, scope(), { name: "Assessment", fields: [{ kind: "email" }], settings: { purpose: "application" } }));
    expect(form.settings).toMatchObject({ purpose: "application", metaEvent: "SubmitApplication" });
    expect((await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { purpose: "contact" } }))).settings.metaEvent).toBe("Contact");
    expect((await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { purpose: "other" } }))).settings.metaEvent).toBe("Contact");
    expect((await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { purpose: "registration", metaEvent: "Webinar_Signup" } }))).settings).toMatchObject({ purpose: "registration", metaEvent: "Webinar_Signup" });
    // Older forms have no type: an opt-in (Lead).
    expect((await as((tx) => createFormFromSpec(tx, scope(), { name: "Plain", fields: [{ kind: "email" }] }))).settings).toMatchObject({ purpose: "optin", metaEvent: "Lead" });
    expect(FORM_PURPOSE_EVENTS).toEqual({ optin: "Lead", application: "SubmitApplication", registration: "CompleteRegistration", contact: "Contact", other: null });
    const templates = [...new Set(Object.values(TEMPLATES))];
    const purposes = (key: string) => new Set(templates.flatMap((tpl) => tpl!.forms.filter((f) => f.key === key).map((f) => f.purpose)));
    expect(purposes("assessment")).toEqual(new Set(["application"]));
    expect(purposes("application")).toEqual(new Set(["application"]));
    expect(purposes("optin")).toEqual(new Set([undefined]));
  });

  it("checks the form: contact field required, valid redirect, and only the account's people", async () => {
    await expect(as((tx) => createFormFromSpec(tx, scope(), { name: "No contact", fields: [{ kind: "text", label: "Hi" }] }))).rejects.toThrow(/email or phone/);
    await expect(as((tx) => createFormFromSpec(tx, scope(), { name: "Bad link", fields: [{ kind: "email" }], settings: { redirectUrl: "javascript:alert(1)" } }))).rejects.toThrow();
    await expect(as((tx) => createFormFromSpec(tx, scope(), { name: "Sneaky", fields: [{ kind: "email" }] }), outsider)).rejects.toThrow();
    const form = await as((tx) => createFormFromSpec(tx, scope(), { name: "Mine", fields: [{ kind: "email" }] }));
    await expect(as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { name: "Theirs" }), outsider)).rejects.toThrow(/No form with that id/);
  });
});
