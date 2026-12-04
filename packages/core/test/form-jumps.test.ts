import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  buildFormFields,
  createAgency,
  createForm,
  createSubAccount,
  formSteps,
  FormValidationError,
  getForm,
  isDisqualified,
  listSubmissions,
  newField,
  saveForm,
  submitForm,
  surveyScore,
  visibleFields,
  type FormField,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

// Step 1: contact + "Are you a business?"; Yes → "Business" step; No → straight to "Last bit"; "Just browsing" → submit.
const fields: FormField[] = [
  { ...newField("first_name", "name"), required: true },
  { ...newField("email", "email"), required: true },
  { ...newField("hidden", "src"), label: "Source", param: "ref" },
  {
    ...newField("radio", "biz"),
    label: "Are you a business?",
    options: ["Yes", "No", "Just browsing"],
    required: true,
    jumps: [
      { equals: "No", to: "last" },
      { equals: "Just browsing", to: "submit" },
    ],
  },
  { ...newField("page_break", "s2"), label: "Business" },
  { ...newField("text", "company_size"), label: "Team size", required: true },
  { ...newField("page_break", "last"), label: "Last bit" },
  { ...newField("textarea", "goal"), label: "Your goal", required: true },
];
const ids = (values: Record<string, string>, layout?: "steps" | "one_per_screen") => visibleFields(fields, values, layout).map((f) => f.id);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("form jumps", () => {
  it("skip the steps between the answer and the target, or finish the form", () => {
    expect(ids({})).toEqual(["name", "email", "src", "biz", "s2", "company_size", "last", "goal"]);
    expect(ids({ biz: "Yes" })).toEqual(["name", "email", "src", "biz", "s2", "company_size", "last", "goal"]);
    expect(ids({ biz: "No" })).toEqual(["name", "email", "src", "biz", "last", "goal"]);
    expect(ids({ biz: "Just browsing" })).toEqual(["name", "email", "src", "biz"]);
    expect(formSteps(fields, { biz: "No" }).map((s) => s.title)).toEqual([null, "Last bit"]);
    expect(formSteps(fields, { biz: "Just browsing" })).toHaveLength(1);

    // Hidden fields are never skipped (they carry the link parameters).
    const tail: FormField[] = [...fields, { ...newField("hidden", "late"), param: "x" }];
    expect(visibleFields(tail, { biz: "Just browsing" }).map((f) => f.id)).toEqual(["name", "email", "src", "biz", "late"]);

    // The jump starts at the next step: a question after it in the same step still shows.
    const same: FormField[] = [fields[3]!, { ...newField("text", "why"), label: "Why?" }, ...fields.slice(4)];
    expect(visibleFields(same, { biz: "No" }).map((f) => f.id)).toEqual(["biz", "why", "last", "goal"]);
    // One question per screen: it starts right after the question.
    expect(visibleFields(same, { biz: "No" }, "one_per_screen").map((f) => f.id)).toEqual(["biz", "last", "goal"]);
  });

  it("skipped questions don't count for scores or disqualify rules", () => {
    const scoring = { enabled: true, points: { company_size: { "10": 5 } }, outcomes: [], scoreFieldKey: null };
    const radioFields: FormField[] = fields.map((f) => (f.id === "company_size" ? { ...f, kind: "radio", options: ["1", "10"] } : f));
    expect(surveyScore(radioFields, scoring as never, { biz: "Yes", company_size: "10" })).toBe(5);
    expect(surveyScore(radioFields, scoring as never, { biz: "No", company_size: "10" })).toBe(0);
    const dq = { rules: [{ fieldId: "company_size", equals: "1" }], tag: null, message: "", redirectUrl: null, hideBooking: false };
    expect(isDisqualified(radioFields, dq as never, { biz: "Yes", company_size: "1" })).toBe(true);
    expect(isDisqualified(radioFields, dq as never, { biz: "No", company_size: "1" })).toBe(false);
  });

  it("are checked on save and applied on submit", async () => {
    const formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Qualify"));
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    const save = (f: FormField[]) => as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Qualify", fields: f, settings: { ...form.settings, saveAnswers: false } }));

    const withJump = (jumps: FormField["jumps"], kind: FormField["kind"] = "radio") => fields.map((f) => (f.id === "biz" ? { ...f, kind, jumps } : f));
    await expect(save(withJump([{ equals: "No", to: "name" }]))).rejects.toThrow("further down");
    await expect(save(withJump([{ equals: "Maybe", to: "last" }]))).rejects.toThrow("isn't one of its choices");
    await expect(save(withJump([{ equals: "No", to: "last" }], "checkboxes"))).rejects.toThrow("only dropdown, single-choice and rating");
    await save(fields);
    expect((await as(owner, (tx) => getForm(tx, subAccountId, formId)))!.fields.find((f) => f.id === "biz")!.jumps).toEqual(fields[3]!.jumps);

    await leadChecksOff(t.admin);
    // "No" skips the business step, so its required question isn't asked; "Yes" needs it.
    const err = await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", biz: "Yes", goal: "Grow" }, {})).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toEqual({ company_size: "This field is required." });
    await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", biz: "No", company_size: "ignored", goal: "Grow" }, {}));
    await visitor((tx) => submitForm(tx, formId, { name: "Ravi", email: "ravi@example.com", biz: "Just browsing" }, {}));
    const subs = await as(owner, (tx) => listSubmissions(tx, subAccountId, formId));
    const answers = subs.map((s) => s.answers.map((a) => a.label));
    expect(answers).toContainEqual(["First name", "Email", "Are you a business?", "Your goal"]);
    expect(answers).toContainEqual(["First name", "Email", "Are you a business?"]);
    expect(JSON.stringify(subs)).not.toContain("ignored");
  });

  it("can be written through the MCP form spec", () => {
    const built = buildFormFields(
      [
        { kind: "email", required: true },
        { id: "biz", kind: "radio", label: "Business?", options: ["Yes", "No"], jumps: [{ equals: "No", to: "submit" }] },
        { id: "more", kind: "page_break", label: "More" },
        { kind: "text", label: "Team size" },
      ],
      [],
    );
    expect(built[1]!.jumps).toEqual([{ equals: "No", to: "submit" }]);
    expect(visibleFields(built, { biz: "No" }).map((f) => f.id)).toEqual(["email", "biz"]);
  });
});
