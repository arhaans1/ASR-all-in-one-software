import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createForm, createSubAccount, formConversion, formStats, newField, pruneFormVisits, recordFormEvent, setFormStatus, type FormField } from "../src";
import { formSteps } from "../src/form-steps";

/** docs/FORMS.md "Analytics" */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const v = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const fields: FormField[] = [
  { ...newField("first_name", "name"), required: true },
  { ...newField("page_break", "s2"), label: "About you" },
  { ...newField("text", "role"), label: "Role" },
  { ...newField("page_break", "s3"), label: "Last bit" },
  { ...newField("email", "email"), required: true },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("form analytics", () => {
  it("counts views, starts, steps reached and submissions per person and day", async () => {
    const formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Enquiry", { fields }));
    const steps = formSteps(fields, {}, "steps");
    expect(steps.map((s) => s.title)).toEqual([null, "About you", "Last bit"]);

    // Four people: one only looks (twice), one starts, one reaches step 2, one sends it.
    await recordFormEvent(run, formId, v(1), "view");
    await recordFormEvent(run, formId, v(1), "view");
    await recordFormEvent(run, formId, v(2), "view");
    await recordFormEvent(run, formId, v(2), "start");
    await recordFormEvent(run, formId, v(3), "view");
    await recordFormEvent(run, formId, v(3), "start");
    await recordFormEvent(run, formId, v(3), "step", 2);
    await recordFormEvent(run, formId, v(4), "view");
    await recordFormEvent(run, formId, v(4), "step", 3);
    await recordFormEvent(run, formId, v(4), "step", 2); // going back doesn't lower the furthest step
    await recordFormEvent(run, formId, v(4), "submit");
    await recordFormEvent(run, formId, "not-a-uuid", "view"); // ignored
    await t.admin.execute(sql`insert into form_submissions (agency_id, sub_account_id, form_id, answers) values (${agencyId}, ${subAccountId}, ${formId}, '[]'), (${agencyId}, ${subAccountId}, ${formId}, '[]')`);

    const s = await as((tx) => formStats(tx, subAccountId, formId, 7, steps.length));
    expect(s).toMatchObject({ views: 5, visitors: 4, starts: 3, submissions: 2, submittedVisitors: 1 });
    expect(s.steps).toEqual([{ step: 1, reached: 4 }, { step: 2, reached: 2 }, { step: 3, reached: 1 }]);
    expect(formConversion(s)).toBe(0.5);
    expect(s.byDay).toHaveLength(7);
    expect(s.byDay.at(-1)).toEqual(expect.objectContaining({ visitors: 4, submissions: 2 }));
    // One-step forms have no step funnel.
    expect((await as((tx) => formStats(tx, subAccountId, formId, 30))).steps).toEqual([]);

    // Others see nothing; paused forms aren't counted.
    expect(await as((tx) => formStats(tx, subAccountId, formId, 7, 3), stranger)).toMatchObject({ views: 0, visitors: 0, submissions: 0 });
    await as((tx) => setFormStatus(tx, subAccountId, formId, "paused"));
    await recordFormEvent(run, formId, v(5), "view");
    expect((await as((tx) => formStats(tx, subAccountId, formId, 7))).visitors).toBe(4);
  });

  it("forgets visits after 100 days", async () => {
    const formId = await as((tx) => createForm(tx, { agencyId, subAccountId, userId: owner }, "Old"));
    await recordFormEvent(run, formId, v(9), "view");
    await t.admin.execute(sql`update form_visits set day = day - 120 where form_id = ${formId}`);
    expect(await pruneFormVisits(run)).toBeGreaterThanOrEqual(1);
    const [{ n }] = (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from form_visits where form_id = ${formId}`)) as unknown as [{ n: number }];
    expect(n).toBe(0);
  });
});
