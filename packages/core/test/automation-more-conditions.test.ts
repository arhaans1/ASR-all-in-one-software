import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCourse,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  describeStep,
  enrollByEmail,
  listPipelineSummaries,
  listStages,
  saveWorkflow,
  setOpportunityStatus,
  type WorkflowStep,
} from "../src";

// If / else conditions: a field contains, Do not disturb is on, an open deal in a stage, access to a course.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("More If / else conditions", () => {
  it("checks field contains, DND, open deal in a stage and course access", async () => {
    const step = (condition: string, field = "", value = "") => ({ id: "c", type: "if_else", condition, tag: "", field, value, yes: [], no: [] }) as WorkflowStep;
    expect(describeStep(step("field_contains", "company_name", "dental"))).toBe("If company_name contains “dental”");
    expect(describeStep(step("dnd_on", "whatsapp"))).toBe("If Do not disturb is on for WhatsApp");
    expect(describeStep(step("dnd_on", "any"))).toBe("If Do not disturb is on");

    const wf = await as((tx) => createWorkflow(tx, scope(), "Checks"));
    const save = (s: WorkflowStep) => as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Checks", trigger: { type: "contact_created" }, steps: [s] }));
    await expect(save(step("field_contains", "source", ""))).rejects.toThrow("Enter the text to look for");
    await expect(save(step("dnd_on", "sms"))).rejects.toThrow("Choose email, WhatsApp or either");
    await expect(save(step("in_stage", ""))).rejects.toThrow("Choose the stage");
    await expect(save(step("has_course", "nope"))).rejects.toThrow("Choose the course");

    await as((tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New", "Won"] }));
    const sales = (await as((tx) => listPipelineSummaries(tx, subAccountId))).find((p) => p.name === "Sales")!;
    const [stageNew, stageWon] = await as((tx) => listStages(tx, subAccountId, sales.id));
    const course = await as((tx) => createCourse(tx, scope(), "Brushing 101"));
    const other = await as((tx) => createCourse(tx, scope(), "Flossing"));

    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", companyName: "Acme Dental Clinic" }))).id;
    await t.admin.execute(sql`update contacts set dnd_channels = '{email}', custom_fields = custom_fields || '{"interests": ["Teeth whitening", "Braces"]}' where id = ${c}`);
    const deal = await as((tx) => createOpportunity(tx, scope(), { contactId: c, pipelineId: sales.id, stageId: stageNew!.id, title: "Whitening" }));
    await as((tx) => enrollByEmail(tx, scope(), course, { email: "asha@example.com" }));
    const [e] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c}) returning id`);

    const check = async (kind: string, field: string, value = "") =>
      (await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_check(${e!.id}, ${kind}, '', ${field}, ${value}) as ok`)))[0]!.ok;
    expect(await check("field_contains", "company_name", "DENTAL")).toBe(true);
    expect(await check("field_contains", "company_name", "ortho")).toBe(false);
    expect(await check("field_contains", "interests", "whiten")).toBe(true);
    expect(await check("field_contains", "company_name", "")).toBe(false);
    expect(await check("dnd_on", "email")).toBe(true);
    expect(await check("dnd_on", "whatsapp")).toBe(false);
    expect(await check("dnd_on", "any")).toBe(true);
    expect(await check("in_stage", stageNew!.id)).toBe(true);
    expect(await check("in_stage", stageWon!.id)).toBe(false);
    expect(await check("has_course", course)).toBe(true);
    expect(await check("has_course", other)).toBe(false);

    // A deal that's no longer open doesn't count; revoked access doesn't either.
    await as((tx) => setOpportunityStatus(tx, subAccountId, deal.id, "lost"));
    expect(await check("in_stage", stageNew!.id)).toBe(false);
    await t.admin.execute(sql`update course_enrollments set status = 'revoked' where course_id = ${course}`);
    expect(await check("has_course", course)).toBe(false);
  });
});
