import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  buildFormFields,
  createAgency,
  createForm,
  createSubAccount,
  FormValidationError,
  getForm,
  headlessFormSnippet,
  isRatingScale,
  listContacts,
  newField,
  RATING_SCALES,
  ratingScale,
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

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("rating questions", () => {
  it("default to 1 to 5 stars and keep their scale as choices", () => {
    const stars = newField("rating", "r");
    expect(stars.options).toEqual(["1", "2", "3", "4", "5"]);
    expect(ratingScale(stars)).toBe("stars");
    expect(ratingScale({ options: [...RATING_SCALES.nps] })).toBe("nps");
    expect(isRatingScale(["1", "2", "3"])).toBe(false);
    // Points, conditions and jumps work on the numbers like on choices.
    const fields: FormField[] = [
      { ...newField("rating", "nps"), options: [...RATING_SCALES.nps], jumps: [{ equals: "10", to: "submit" }] },
      { ...newField("textarea", "why"), label: "What could we do better?", showIf: { fieldId: "nps", equals: "3" } },
      newField("page_break", "s2"),
      newField("text", "more"),
    ];
    expect(visibleFields(fields, { nps: "3" }).map((f) => f.id)).toEqual(["nps", "why", "s2", "more"]);
    expect(visibleFields(fields, { nps: "10" }).map((f) => f.id)).toEqual(["nps"]);
    expect(surveyScore(fields, { enabled: true, points: { nps: { "9": 2, "10": 3 } }, outcomes: [], scoreFieldKey: null }, { nps: "9" })).toBe(2);
  });

  it("are checked on save and submit, and saved on the contact as a number", async () => {
    const formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Feedback"));
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    const fields: FormField[] = [
      { ...newField("email", "email"), required: true },
      { ...newField("rating", "stars"), label: "How was your visit?", required: true },
      { ...newField("rating", "nps"), label: "How likely are you to recommend us?", options: [...RATING_SCALES.nps] },
    ];
    const save = (f: FormField[]) => as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Feedback", fields: f, settings: { ...form.settings, saveAnswers: true } }));
    await expect(save(fields.map((f) => (f.id === "stars" ? { ...f, options: ["1", "2", "9"] } : f)))).rejects.toThrow("pick a rating scale");
    await save(fields);
    const saved = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    const starsKey = saved.fields.find((f) => f.id === "stars")!.customFieldKey!;
    expect(starsKey).toBeTruthy();

    await leadChecksOff(t.admin);
    const err = await visitor((tx) => submitForm(tx, formId, { email: "asha@example.com", stars: "6" }, {})).catch((e) => e);
    expect(err).toBeInstanceOf(FormValidationError);
    expect(err.fieldErrors).toEqual({ stars: "Pick a rating from 1 to 5." });
    await visitor((tx) => submitForm(tx, formId, { email: "asha@example.com", stars: "4", nps: "0" }, {}));
    const [contact] = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "asha@example.com" }))).rows;
    expect((contact!.customFields as Record<string, unknown>)[starsKey]).toBe(4);
    const four = await as(owner, (tx) => listContacts(tx, subAccountId, { fields: [{ key: starsKey, op: "is", value: "4" }] }));
    expect(four.total).toBe(1);
  });

  it("can be written through the MCP form spec and custom-designed forms", () => {
    const built = buildFormFields([{ kind: "email" }, { id: "nps", kind: "rating", label: "Recommend us?", scale: "nps" }, { id: "s", kind: "rating" }], []);
    expect(built[1]!.options).toHaveLength(11);
    expect(built[2]!.options).toEqual(["1", "2", "3", "4", "5"]);
    expect(headlessFormSnippet("form-1", built, "Send")).toContain("<option>10</option>");
  });
});
