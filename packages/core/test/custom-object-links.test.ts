import { pipelineStages, subAccountMembers, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  contactObjectRecords,
  createAgency,
  createCompany,
  createContact,
  createCustomObject,
  createObjectRecord,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  exportObjectRecords,
  getObjectRecord,
  importObjectRecords,
  linkableObjectRecords,
  linkedObjectRecords,
  linkRecordTo,
  listContacts,
  listObjectRecords,
  describeFilter,
  recordLinkChoices,
  recordMergeFields,
  saveWorkflow,
  setWorkflowStatus,
  unlinkRecordFrom,
  updateObjectRecord,
  type WorkflowTrigger,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let objectId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (sub = subAccountId) => ({ agencyId, subAccountId: sub });
const contact = (input: { firstName: string; email?: string; phone?: string }, sub = subAccountId) =>
  as(owner, (tx) => createContact(tx, { agencyId, subAccountId: sub, userId: owner }, input)).then((c) => c.id);
async function deal(title: string, sub = subAccountId) {
  const pipelineId = await as(owner, (tx) => createPipeline(tx, scope(sub), { name: `Sales ${title}`, stages: ["New"] }));
  const [stage] = await t.admin.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
  const contactId = await contact({ firstName: `Buyer ${title}` }, sub);
  const d = await as(owner, (tx) => createOpportunity(tx, { ...scope(sub), userId: owner }, { pipelineId, stageId: stage!.id, contactId, title, value: 50000 }));
  return typeof d === "string" ? d : (d as { id: string }).id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Insure Co" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Gym" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  objectId = await as(owner, (tx) =>
    createCustomObject(tx, scope(), {
      name: "Policy",
      pluralName: "Policies",
      primaryLabel: "Policy number",
      fields: [
        { label: "Premium", type: "monetary" },
        { label: "Renews on", type: "date" },
        { label: "Plan", type: "select", options: ["Health", "Life"] },
      ],
    }),
  );
});
afterAll(async () => {
  await t?.cleanup();
});

describe("custom object links to deals and companies", () => {
  it("links records to deals and companies both ways, within the account and the person's access", async () => {
    const recordId = await as(owner, (tx) => createObjectRecord(tx, scope(), objectId, { name: "POL-100" }));
    const dealId = await deal("Family cover");
    const otherDeal = await deal("Gym deal", otherSub);
    const companyId = await as(owner, (tx) => createCompany(tx, scope(), { name: "Rao Traders" }));

    expect((await as(owner, (tx) => recordLinkChoices(tx, subAccountId, recordId, "deal"))).map((d) => [d.name, d.detail])).toEqual([["Family cover", "Buyer Family cover"]]);
    expect(await as(owner, (tx) => linkRecordTo(tx, scope(), recordId, "deal", [dealId]))).toBe(1);
    expect(await as(owner, (tx) => linkRecordTo(tx, scope(), recordId, "deal", [dealId]))).toBe(0); // already linked
    await expect(as(owner, (tx) => linkRecordTo(tx, scope(), recordId, "deal", [otherDeal]))).rejects.toThrow("Those deals weren't found in this account.");
    expect(await as(owner, (tx) => linkRecordTo(tx, scope(), recordId, "company", [companyId]))).toBe(1);
    expect(await as(owner, (tx) => recordLinkChoices(tx, subAccountId, recordId, "deal"))).toEqual([]);

    const r = (await as(owner, (tx) => getObjectRecord(tx, subAccountId, recordId)))!;
    expect(r.deals).toEqual([{ id: dealId, title: "Family cover", value: 50000, currency: "INR", status: "open" }]);
    expect(r.companies).toEqual([{ id: companyId, name: "Rao Traders" }]);
    expect((await as(owner, (tx) => linkedObjectRecords(tx, subAccountId, "deal", dealId))).map((x) => [x.name, x.objectName])).toEqual([["POL-100", "Policy"]]);
    expect((await as(owner, (tx) => linkedObjectRecords(tx, subAccountId, "company", companyId))).map((x) => x.name)).toEqual(["POL-100"]);
    expect(await as(owner, (tx) => linkableObjectRecords(tx, subAccountId, "deal", dealId))).toEqual([]);

    // A team member without Opportunities sees the company link but not the deal (and can't link deals).
    const seen = (await as(member, (tx) => getObjectRecord(tx, subAccountId, recordId)))!;
    expect(seen.deals).toEqual([]);
    expect(seen.companies).toHaveLength(1);
    await expect(as(member, (tx) => linkRecordTo(tx, scope(), recordId, "deal", [dealId]))).rejects.toThrow("Those deals weren't found in this account.");

    await as(owner, (tx) => unlinkRecordFrom(tx, subAccountId, recordId, "company", companyId));
    await expect(as(owner, (tx) => unlinkRecordFrom(tx, subAccountId, recordId, "company", companyId))).rejects.toThrow("You don't have permission to change these records.");
    expect((await as(owner, (tx) => linkableObjectRecords(tx, subAccountId, "company", companyId))).map((x) => x.name)).toContain("POL-100");
    await as(owner, (tx) => unlinkRecordFrom(tx, subAccountId, recordId, "deal", dealId));
    expect((await as(owner, (tx) => getObjectRecord(tx, subAccountId, recordId)))!.deals).toEqual([]);
  });

  it("imports records from CSV rows: fields by label or key, contacts by email or phone, bad rows skipped with the reason", async () => {
    const asha = await contact({ firstName: "Asha", email: "asha@example.com" });
    const ravi = await contact({ firstName: "Ravi", phone: "+919876543210" });
    const result = await as(owner, (tx) =>
      importObjectRecords(tx, scope(), objectId, [
        { "Policy number": "POL-1", Premium: "12000", "renews_on": "2027-03-01", Plan: "Health", "Contact email": "ASHA@example.com", Notes: "x" },
        { "Policy number": "POL-2", Premium: "abc", Plan: "Life", "Contact email": "", Notes: "" },
        { "Policy number": "", Premium: "5000", Plan: "Life", "Contact email": "", Notes: "" },
        { "Policy number": "POL-3", Premium: "8000", Plan: "Life", Phone: "098765 43210", Notes: "" },
        { "Policy number": "POL-4", Premium: "", Plan: "Gold", "Contact email": "nobody@example.com", Notes: "" },
        { "Policy number": "POL-5", Premium: "", Plan: "", "Contact email": "nobody@example.com", Notes: "" },
      ]),
    );
    expect(result.added).toBe(3);
    expect(result.linked).toBe(2);
    expect(result.ignored).toEqual(["Notes"]);
    expect(result.failed.map((f) => f.line)).toEqual([3, 4, 6]);
    expect(result.failed[1]!.error).toBe("No policy number.");

    const rows = await as(owner, (tx) => listObjectRecords(tx, subAccountId, objectId));
    const pol1 = rows.find((x) => x.name === "POL-1")!;
    expect(pol1.values).toMatchObject({ premium: 12000, renews_on: "2027-03-01", plan: "Health" });
    expect(pol1.contacts).toBe(1);
    expect(rows.find((x) => x.name === "POL-5")!.contacts).toBe(0);
    expect((await as(owner, (tx) => contactObjectRecords(tx, subAccountId, asha))).map((x) => x.name)).toEqual(["POL-1"]);
    expect((await as(owner, (tx) => contactObjectRecords(tx, subAccountId, ravi))).map((x) => x.name)).toEqual(["POL-3"]);

    // The contacts list filter: has (or hasn't) a record of the object, optionally with a field value.
    const names = async (record: Parameters<typeof describeFilter>[0]["record"]) =>
      (await as(owner, (tx) => listContacts(tx, subAccountId, { record }))).rows.map((c) => c.firstName).filter((n) => n === "Asha" || n === "Ravi").sort();
    expect(await names({ objectId })).toEqual(["Asha", "Ravi"]);
    expect(await names({ objectId, key: "plan", value: "health" })).toEqual(["Asha"]);
    expect(await names({ objectId, key: "$name", value: "pol-3" })).toEqual(["Ravi"]);
    expect(await names({ objectId, key: "premium", value: "8000" })).toEqual(["Ravi"]);
    expect(await names({ objectId, none: true, key: "plan", value: "Health" })).toEqual(["Ravi"]);
    expect(describeFilter({ record: { objectId, key: "plan", value: "Health" } }, { object: () => "Policy", objectField: () => "Plan" })).toEqual(['Has a Policy record with Plan "Health"']);

    // Export: the same columns read back (first linked contact's email / phone), newest first.
    const out = await as(owner, (tx) => exportObjectRecords(tx, subAccountId, objectId));
    expect(out.object.primaryLabel).toBe("Policy number");
    const pol3 = out.rows.find((x) => x.name === "POL-3")!;
    expect(pol3).toMatchObject({ email: null, phone: "+919876543210", people: ["Ravi"] });
    expect(out.rows.find((x) => x.name === "POL-1")).toMatchObject({ email: "asha@example.com", values: { premium: 12000, plan: "Health" } });
    await expect(as(owner, (tx) => exportObjectRecords(tx, otherSub, objectId))).rejects.toThrow("No custom object with that id in this account.");

    await expect(as(owner, (tx) => importObjectRecords(tx, scope(), objectId, [{ Title: "x" }]))).rejects.toThrow("The file needs a “Policy number” column.");
    await expect(as(owner, (tx) => importObjectRecords(tx, scope(), objectId, []))).rejects.toThrow("There are no rows in that file.");
    await expect(as(owner, (tx) => importObjectRecords(tx, scope(), objectId, Array.from({ length: 1001 }, () => ({ "Policy number": "P" }))))).rejects.toThrow(
      "Import up to 1000 rows at a time.",
    );
    // Another account's object isn't found; a member without "Add contacts" can't import.
    await expect(as(owner, (tx) => importObjectRecords(tx, scope(otherSub), objectId, [{ Name: "x" }]))).rejects.toThrow("No custom object with that id in this account.");
  });

  it("starts “Custom object record” automations when a record is added to a contact or changes, with {{record.*}}", async () => {
    const workflow = async (name: string, trigger: WorkflowTrigger) => {
      const id = await as(owner, (tx) => createWorkflow(tx, { ...scope(), userId: owner }, name));
      await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
      await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
      return id;
    };
    const runs = async (workflowId: string) =>
      (await t.admin.select({ contactId: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).map((r) => r.contactId).sort();
    const other = await as(owner, (tx) => createCustomObject(tx, scope(), { name: "Vehicle", pluralName: "Vehicles", primaryLabel: "Registration" }));
    const added = await workflow("Policy added", { type: "object_record", objectId, event: "added", field: null });
    const anyAdded = await workflow("Any record added", { type: "object_record", objectId: null, event: "added", field: null });
    const premium = await workflow("Premium changed", { type: "object_record", objectId, event: "changed", field: "premium" });
    const renamed = await workflow("Renamed", { type: "object_record", objectId, event: "changed", field: "$name" });
    const anyChange = await workflow("Any change", { type: "object_record", objectId: null, event: "changed", field: null });

    const kiran = await contact({ firstName: "Kiran", email: "kiran@example.com" });
    const leela = await contact({ firstName: "Leela", email: "leela@example.com" });
    const recordId = await as(owner, (tx) => createObjectRecord(tx, scope(), objectId, { name: "POL-900", values: { premium: "15000", plan: "Life" }, contactIds: [kiran] }));
    await as(owner, (tx) => createObjectRecord(tx, scope(), other, { name: "KA-01-1234", contactIds: [leela] }));
    expect(await runs(added)).toEqual([kiran]);
    expect((await runs(anyAdded)).length).toBe(2);
    const firm = await as(owner, (tx) => createCompany(tx, scope(), { name: "Trigger Co" }));
    await as(owner, (tx) => linkRecordTo(tx, scope(), recordId, "company", [firm]));
    expect(await runs(added)).toEqual([kiran]); // a company link isn't a contact

    // Changes start the run for every linked contact; a field filter needs that field to change.
    await as(owner, (tx) => importObjectRecords(tx, scope(), objectId, [{ "Policy number": "POL-901", "Contact email": "leela@example.com" }]));
    expect(await runs(added)).toEqual([kiran, leela].sort());
    await t.admin.execute(sql`insert into custom_object_record_contacts (agency_id, sub_account_id, record_id, contact_id) values (${agencyId}, ${subAccountId}, ${recordId}, ${leela}) on conflict do nothing`);
    await t.admin.execute(sql`delete from workflow_enrollments where workflow_id in (${premium}, ${renamed}, ${anyChange})`);
    await as(owner, (tx) => updateObjectRecord(tx, subAccountId, recordId, { values: { plan: "Health" } }));
    expect([await runs(premium), await runs(renamed), (await runs(anyChange)).length]).toEqual([[], [], 2]);
    await as(owner, (tx) => updateObjectRecord(tx, subAccountId, recordId, { values: { premium: "18000" } }));
    expect((await runs(premium)).length).toBe(2);
    await as(owner, (tx) => updateObjectRecord(tx, subAccountId, recordId, { name: "POL-900A" }));
    expect((await runs(renamed)).length).toBe(2);
    // Saving the same values starts nothing.
    await t.admin.execute(sql`delete from workflow_enrollments where workflow_id = ${anyChange}`);
    await as(owner, (tx) => updateObjectRecord(tx, subAccountId, recordId, { values: { plan: "Health" } }));
    expect(await runs(anyChange)).toEqual([]);

    // {{record.*}}: Kiran's latest record of the trigger's object.
    const [en] = await t.admin.select({ id: workflowEnrollments.id }).from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, premium), eq(workflowEnrollments.contactId, kiran)));
    const [ctx] = await t.admin.execute<{ r: Parameters<typeof recordMergeFields>[0] }>(sql`select app.workflow_record_context(${en!.id}) as r`);
    expect(recordMergeFields(ctx!.r)).toMatchObject({ name: "POL-900A", object: "Policy", premium: "18,000", plan: "Health", renews_on: "" });
  });
});
