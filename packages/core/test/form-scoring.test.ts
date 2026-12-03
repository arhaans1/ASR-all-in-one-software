import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  createAgency,
  createCustomField,
  createForm,
  createSubAccount,
  DEFAULT_SCORING,
  fillScore,
  getForm,
  listContacts,
  listSubmissions,
  newField,
  saveForm,
  setFormStatus,
  submitForm,
  surveyOutcome,
  surveyScore,
  type FormField,
  type ScoringSettings,
} from "../src";

const fields: FormField[] = [
  { ...newField("first_name", "name"), required: true },
  { ...newField("email", "email"), required: true },
  { ...newField("radio", "stage"), label: "Where are you now?", options: ["Starting", "Growing", "Scaling"], required: true },
  { ...newField("checkboxes", "has"), label: "What do you have?", options: ["Website", "Ads", "Team"] },
  { ...newField("radio", "budget"), label: "Budget?", options: ["Low", "High"], showIf: { fieldId: "stage", equals: "Scaling" } },
  { ...newField("radio", "fit"), label: "Is this for a business?", options: ["Yes", "No"] },
];
const scoring: ScoringSettings = {
  enabled: true,
  points: { stage: { Starting: 1, Growing: 3, Scaling: 5 }, has: { Website: 1, Ads: 2, Team: 3 }, budget: { High: 10 } },
  outcomes: [
    { label: "Cold", min: 0, max: 3, tags: ["score-cold"], message: "", redirectUrl: null },
    { label: "Warm", min: 4, max: 9, tags: ["score-warm"], message: "You scored {{score}} ({{outcome}}).", redirectUrl: null },
    { label: "Hot", min: 10, max: 100, tags: ["score-hot", "call-now"], message: "", redirectUrl: "https://example.com/book" },
  ],
  scoreFieldKey: "quiz_score",
};

describe("scoring rules", () => {
  it("adds the points of visible answers only, checkboxes summed", () => {
    expect(surveyScore(fields, scoring, { stage: "Growing", has: ["Website", "Team"] })).toBe(7);
    // "budget" only shows for Scaling: a hidden answer doesn't count.
    expect(surveyScore(fields, scoring, { stage: "Growing", budget: "High" })).toBe(3);
    expect(surveyScore(fields, scoring, { stage: "Scaling", budget: "High" })).toBe(15);
    expect(surveyScore(fields, scoring, { stage: "Unknown" })).toBe(0);
  });
  it("picks the first outcome whose range holds the score", () => {
    expect(surveyOutcome(scoring, 2)).toBe(0);
    expect(surveyOutcome(scoring, 7)).toBe(1);
    expect(surveyOutcome(scoring, 500)).toBeNull();
    expect(surveyOutcome({ ...scoring, outcomes: [{ ...scoring.outcomes[0]!, min: 9, max: 5 }] }, 7)).toBe(0); // reversed range still works
    expect(fillScore("You scored {{ score }}: {{outcome}}", 7, "Warm")).toBe("You scored 7: Warm");
  });
});

let t: TestDb;
let owner: string;
let subAccountId: string;
let formId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const contactBy = async (q: string) => (await as(owner, (tx) => listContacts(tx, subAccountId, { q }))).rows[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  await as(owner, (tx) => createCustomField(tx, { agencyId, subAccountId }, { label: "Quiz score", key: "quiz_score", type: "number" }));
  formId = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Business assessment"));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("scored survey on a form", () => {
  it("needs points before scoring can be switched on", async () => {
    const form = (await as(owner, (tx) => getForm(tx, subAccountId, formId)))!;
    await expect(as(owner, (tx) => saveForm(tx, subAccountId, formId, { name: "Business assessment", fields, settings: { ...form.settings, scoring: { ...DEFAULT_SCORING, enabled: true } } }))).rejects.toThrow("give points");
    await as(owner, (tx) =>
      saveForm(tx, subAccountId, formId, {
        name: "Business assessment",
        fields,
        settings: { ...form.settings, saveAnswers: false, tags: ["assessment"], scoring, disqualify: { rules: [{ fieldId: "fit", equals: "No" }], tags: ["not-a-fit"], message: "Sorry, not a fit.", redirectUrl: null } },
      }),
    );
    await as(owner, (tx) => setFormStatus(tx, subAccountId, formId, "active"));
  });

  it("scores, shows the outcome's message, tags the contact and saves the score", async () => {
    // A visitor's own survey_* keys are dropped (they can't pick the "Hot" tags).
    const r = await visitor((tx) => submitForm(tx, formId, { name: "Asha", email: "asha@example.com", stage: "Growing", has: ["Website", "Team"] }, { survey_outcome: "2", survey_score: "99", page: "/quiz" }));
    expect(r).toMatchObject({ disqualified: false, score: 7, outcome: "Warm", successMessage: "You scored 7 (Warm).", redirectUrl: null });
    const asha = await contactBy("asha");
    expect(asha.tags.sort()).toEqual(["assessment", "score-warm"]);
    expect(asha.customFields?.quiz_score).toBe(7);
    const [sub] = await as(owner, (tx) => listSubmissions(tx, subAccountId, formId));
    expect(sub!.answers.at(-1)).toEqual({ label: "Score", value: "7 (Warm)" });
    expect(sub!.meta).toMatchObject({ survey_score: "7", survey_outcome: "1", page: "/quiz" });
  });

  it("uses the outcome's page, and the form's message when the outcome has none", async () => {
    const hot = await visitor((tx) => submitForm(tx, formId, { name: "Ravi", email: "ravi@example.com", stage: "Scaling", budget: "High" }, {}));
    expect(hot).toMatchObject({ score: 15, outcome: "Hot", redirectUrl: "https://example.com/book" });
    expect((await contactBy("ravi")).tags.sort()).toEqual(["assessment", "call-now", "score-hot"]);
    const cold = await visitor((tx) => submitForm(tx, formId, { name: "Neha", email: "neha@example.com", stage: "Starting" }, {}));
    expect(cold).toMatchObject({ score: 1, outcome: "Cold" });
    expect(cold.successMessage).toBe((await as(owner, (tx) => getForm(tx, subAccountId, formId)))!.settings.successMessage);
  });

  it("disqualified leads get the disqualify message and no outcome tags; the score is still kept", async () => {
    const r = await visitor((tx) => submitForm(tx, formId, { name: "Sam", email: "sam@example.com", stage: "Scaling", budget: "High", fit: "No" }, {}));
    expect(r).toMatchObject({ disqualified: true, successMessage: "Sorry, not a fit." });
    const sam = await contactBy("sam");
    expect(sam.tags.sort()).toEqual(["assessment", "not-a-fit"]);
    expect(sam.customFields?.quiz_score).toBe(15);
  });
});
