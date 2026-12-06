import { contacts, subAccountMembers, workflowEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomField,
  createSubAccount,
  createWorkflow,
  describeStep,
  listContacts,
  listCustomFields,
  runDueWorkflows,
  saveWorkflow,
  setLeadScore,
  setWorkflowStatus,
  workflowProgress,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts"] }]);
});
afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, steps: WorkflowStep[], trigger: WorkflowTrigger = { type: "tag_added", tag: name.toLowerCase().replace(/\W+/g, "-") }, active = true) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps }));
  if (active) await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return { id, tag: trigger.type === "tag_added" ? trigger.tag : "" };
}
const contact = async (first: string, tags: string[] = []) =>
  (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, email: `${first.toLowerCase()}@example.com`, tags }))).id;
const score = async (id: string) => (await t.admin.select({ s: contacts.leadScore }).from(contacts).where(eq(contacts.id, id)))[0]!.s;
const details = async (wf: string) => (await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
const enrollment = async (wf: string, c: string) =>
  (await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wf), eq(workflowEnrollments.contactId, c))))[0];
const drain = async () => {
  for (let i = 0; i < 5; i++) if ((await runDueWorkflows(run)).claimed === 0) return;
};

describe("Change lead score step", () => {
  it("adds, subtracts and sets, and later steps see the new score", async () => {
    const { tag } = await workflow("Scoring", [
      { id: "a", type: "adjust_score", mode: "add", amount: 15 },
      { id: "b", type: "adjust_score", mode: "subtract", amount: 5 },
      { id: "c", type: "add_tag", tag: "score-{{contact.lead_score}}" },
      { id: "d", type: "adjust_score", mode: "set", amount: 3 },
    ]);
    const c = await contact("Asha", [tag]);
    await drain();
    expect(await score(c)).toBe(3);
    const [row] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c));
    expect(row!.tags).toContain("score-10");
  });

  it("If / else can branch on the lead score", async () => {
    const { id: wf, tag } = await workflow("Hot leads", [
      { id: "s", type: "adjust_score", mode: "add", amount: 60 },
      { id: "if", type: "if_else", condition: "field_at_least", field: "lead_score", value: "50", tag: "", yes: [{ id: "y", type: "add_tag", tag: "hot" }], no: [{ id: "n", type: "add_tag", tag: "cold" }] },
    ]);
    const c = await contact("Bala", [tag]);
    await drain();
    const [row] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c));
    expect(row!.tags).toContain("hot");
    expect(row!.tags).not.toContain("cold");
    expect((await details(wf)).join(" ")).toMatch(/now 60/);
  });
});

describe("Lead score reached trigger", () => {
  it("starts when the score rises to the level, not when it falls or is already above", async () => {
    const { id: wf } = await workflow("Reached 50", [{ id: "t", type: "add_tag", tag: "sales-ready" }], { type: "lead_score_reached", score: 50 });
    const c = await contact("Chitra");
    await as(owner, (tx) => setLeadScore(tx, subAccountId, c, 40));
    expect(await enrollment(wf, c)).toBeUndefined();
    await as(owner, (tx) => setLeadScore(tx, subAccountId, c, 55));
    expect(await enrollment(wf, c)).toBeDefined();
    await drain();
    const [row] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c));
    expect(row!.tags).toContain("sales-ready");

    const d = await contact("Dev");
    await as(owner, (tx) => setLeadScore(tx, subAccountId, d, 80));
    await t.admin.delete(workflowEnrollments).where(eq(workflowEnrollments.contactId, d));
    await as(owner, (tx) => setLeadScore(tx, subAccountId, d, 70)); // falls: no start
    await as(owner, (tx) => setLeadScore(tx, subAccountId, d, 90)); // already above: no start
    expect(await enrollment(wf, d)).toBeUndefined();
  });

  it("a Change lead score step can start it", async () => {
    const { id: reached } = await workflow("Reached 100", [{ id: "t", type: "add_tag", tag: "vip" }], { type: "lead_score_reached", score: 100 });
    const { tag } = await workflow("Big bump", [{ id: "s", type: "adjust_score", mode: "add", amount: 100 }]);
    const c = await contact("Esha", [tag]);
    await drain();
    expect(await enrollment(reached, c)).toBeDefined();
  });
});

describe("setting the score by hand", () => {
  it("works for teammates with Contacts, not for strangers", async () => {
    const c = await contact("Hari");
    expect(await as(sam, (tx) => setLeadScore(tx, subAccountId, c, 12))).toBe(12);
    expect(await score(c)).toBe(12);
    await expect(as(stranger, (tx) => setLeadScore(tx, subAccountId, c, 99))).rejects.toThrow();
    expect(await score(c)).toBe(12);
    await expect(as(owner, (tx) => setLeadScore(tx, subAccountId, c, 1.5))).rejects.toThrow();
  });

  it("filters contacts by lead score", async () => {
    const c = await contact("Indu");
    await as(owner, (tx) => setLeadScore(tx, subAccountId, c, 5000));
    const r = await as(owner, (tx) => listContacts(tx, subAccountId, { fields: [{ key: "lead_score", op: "gt", value: "4999" }] }));
    expect(r.rows.map((x) => x.id)).toEqual([c]);
    expect(r.rows[0]!.leadScore).toBe(5000);
  });

  it("a new custom field named Lead score gets its own key", async () => {
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Lead score", type: "number" }));
    const f = (await as(owner, (tx) => listCustomFields(tx, subAccountId))).find((x) => x.label === "Lead score");
    expect(f?.key).toBe("lead_score_2");
  });
});

describe("step labels", () => {
  it("describes the new steps", () => {
    expect(describeStep({ id: "a", type: "adjust_score", mode: "add", amount: 10 })).toMatch(/10/);
    expect(describeStep({ id: "s", type: "adjust_score", mode: "set", amount: 3 })).toBe("Set lead score to 3");
  });
});
