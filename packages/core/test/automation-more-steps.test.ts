import { contacts, opportunities, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomField,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  describeStep,
  listNotes,
  listPipelineSummaries,
  listStages,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  workflowProgress,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let tara: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  tara = await t.createUser("tara@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Clinic" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts"] },
    { subAccountId, agencyId, userId: tara, role: "user", modules: ["contacts"] },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

/** An active workflow started by a tag, so each test enrolls only the contacts it tags. */
async function workflow(name: string, steps: WorkflowStep[], tag = name.toLowerCase().replace(/\W+/g, "-")) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  const trigger: WorkflowTrigger = { type: "tag_added", tag };
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return { id, tag };
}
const contact = async (first: string, tags: string[], extra: Record<string, unknown> = {}) =>
  (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, email: `${first.toLowerCase()}@example.com`, tags, ...extra }))).id;
/** Like a contact from a form (createContact makes the person adding it the owner). */
const unowned = async (first: string, tags: string[]) => {
  const id = await contact(first, []);
  await t.admin.update(contacts).set({ ownerUserId: null }).where(eq(contacts.id, id));
  await as(owner, (tx) => tx.update(contacts).set({ tags }).where(eq(contacts.id, id)));
  return id;
};
const row = async (id: string) => (await t.admin.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const details = async (wf: string) => (await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);

describe("Update contact field", () => {
  it("types the value like an import, clears on empty, skips what doesn't fit, and later steps see the new value", async () => {
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Points", type: "number" }));
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Joined on", type: "date" }));
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Interests", type: "multi_select", options: ["Braces", "Whitening", "Implants"] }));
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "VIP", type: "checkbox" }));
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Plan", type: "select", options: ["Gold", "Silver"] }));
    const { id: wf, tag } = await workflow("Fields", [
      { id: "a", type: "update_field", field: "points", value: "1,250" },
      { id: "b", type: "update_field", field: "joined_on", value: "30/11/2026" },
      { id: "c", type: "update_field", field: "interests", value: "whitening, braces" },
      { id: "d", type: "update_field", field: "vip", value: "yes" },
      { id: "e", type: "update_field", field: "plan", value: "Platinum" }, // not a choice: skipped
      { id: "f", type: "update_field", field: "company_name", value: "{{contact.first_name}} Clinic" },
      { id: "g", type: "update_field", field: "source", value: "" }, // clears
      { id: "h", type: "update_field", field: "first_name", value: "Asha R" },
      { id: "i", type: "update_field", field: "nope", value: "x" }, // no such field: skipped
      { id: "j", type: "add_note", body: "Now {{contact.name}}, score {{contact.points}}" },
    ]);
    const asha = await contact("Asha", [tag], { source: "instagram" });
    expect(await runDueWorkflows(run)).toMatchObject({ completed: 1 });

    const c = await row(asha);
    expect(c.customFields).toMatchObject({ points: 1250, joined_on: "2026-11-30", interests: ["Whitening", "Braces"], vip: true });
    expect(c.customFields).not.toHaveProperty("plan");
    expect(c.companyName).toBe("Asha Clinic");
    expect(c.source).toBeNull();
    expect(c.firstName).toBe("Asha R");
    const notes = await as(owner, (tx) => listNotes(tx, subAccountId, asha));
    expect(notes.map((n) => n.body)).toContain("Now Asha R, score 1250");

    const log = await details(wf);
    expect(log).toEqual(expect.arrayContaining([
      "Set points to “1,250”: done",
      "Clear Source: cleared",
      expect.stringMatching(/^Set plan to “Platinum”: Plan: "Platinum" isn't one of the choices/),
      "Set nope to “x”: there's no contact field with that key",
    ]));
    const skipped = (await as(owner, (tx) => workflowProgress(tx, wf))).recent.filter((r) => r.kind === "skipped");
    expect(skipped).toHaveLength(2);
  });

  it("{{right_now.date}} is today in the account's time zone, not the server's UTC", async () => {
    // 1:30 am on 6 Dec in India; still 5 Dec in UTC and in Los Angeles.
    const now = () => new Date("2026-12-05T20:00:00Z");
    const { tag } = await workflow("Today", [
      { id: "a", type: "update_field", field: "joined_on", value: "{{right_now.date}}" },
      { id: "b", type: "add_note", body: "Seen {{right_now.day_of_week}} {{right_now.date}} at {{right_now.time}}" },
    ]);
    const india = await contact("Kavya", [tag]);
    expect(await runDueWorkflows(run, { now })).toMatchObject({ completed: 1 });
    expect((await row(india)).customFields).toMatchObject({ joined_on: "2026-12-06" });
    expect((await as(owner, (tx) => listNotes(tx, subAccountId, india))).map((n) => n.body)).toContain("Seen Sunday 06/12/2026 at 1:30 am");

    await t.admin.execute(`update public.sub_accounts set timezone = 'America/Los_Angeles' where id = '${subAccountId}'` as never);
    try {
      const la = await contact("Lena", [tag]);
      expect(await runDueWorkflows(run, { now })).toMatchObject({ completed: 1 });
      expect((await row(la)).customFields).toMatchObject({ joined_on: "2026-12-05" });
      expect((await as(owner, (tx) => listNotes(tx, subAccountId, la))).map((n) => n.body)).toContain("Seen Saturday 05/12/2026 at 12:00 pm");
    } finally {
      await t.admin.execute(`update public.sub_accounts set timezone = 'Asia/Kolkata' where id = '${subAccountId}'` as never);
    }
  });

  it("leaves read-only fields alone and won't touch another account's contact", async () => {
    await as(owner, (tx) => createCustomField(tx, scope(), { label: "Locked", type: "text" }));
    await t.admin.execute(`update public.custom_field_definitions set read_only = true where key = 'locked' and sub_account_id = '${subAccountId}'` as never);
    const { id: wf, tag } = await workflow("Locked", [{ id: "a", type: "update_field", field: "locked", value: "changed" }]);
    const bala = await contact("Bala", [tag]);
    await runDueWorkflows(run);
    expect((await row(bala)).customFields).not.toHaveProperty("locked");
    expect(await details(wf)).toContain("Set locked to “changed”: that field is filled in by the app");

    // The SQL step itself only reaches the enrollment's own contact.
    const [enr] = (await t.admin.execute(`select id from public.workflow_enrollments where workflow_id = '${wf}' limit 1` as never)) as unknown as { id: string }[];
    expect(enr).toBeDefined();
    const other = (await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: otherSub, userId: owner }, { firstName: "Elsewhere" }))).id;
    await run((tx) => tx.execute(`select app.workflow_update_field('${enr!.id}', 'first_name', '"Hacked"'::jsonb)` as never));
    expect((await row(other)).firstName).toBe("Elsewhere");
    expect((await row(bala)).firstName).toBe("Hacked");
  });
});

describe("Assign owner", () => {
  it("shares contacts out evenly among the chosen teammates, keeps an existing owner, and ignores outsiders", async () => {
    const stranger = await t.createUser("stranger@example.com");
    const { id: wf, tag } = await workflow("Round robin", [{ id: "a", type: "assign_owner", userIds: [sam, tara, stranger], keepExisting: true }]);
    const ids = [] as string[];
    for (const n of ["C1", "C2", "C3", "C4"]) ids.push(await unowned(n, [tag]));
    const owned = await contact("Owned", [tag], { ownerUserId: owner });
    await runDueWorkflows(run);
    const owners = await Promise.all(ids.map(async (id) => (await row(id)).ownerUserId));
    expect(owners.filter((o) => o === sam)).toHaveLength(2);
    expect(owners.filter((o) => o === tara)).toHaveLength(2);
    expect((await row(owned)).ownerUserId).toBe(owner);
    const log = await details(wf);
    expect(log.filter((d) => /^Assign owner \(shared between 3 people\): assigned to \S.*$/.test(d ?? ""))).toHaveLength(4);
    expect(log).toContain("Assign owner (shared between 3 people): they already have an owner");

    // Only outsiders picked: skipped.
    const { id: wf2, tag: tag2 } = await workflow("Outsider", [{ id: "a", type: "assign_owner", userIds: [stranger], keepExisting: false }]);
    const lone = await unowned("Lone", [tag2]);
    await runDueWorkflows(run);
    expect((await row(lone)).ownerUserId).toBeNull();
    expect(await details(wf2)).toContain("Assign owner: nobody on the team to assign");
  });

  it("needs at least one person", async () => {
    const id = await as(owner, (tx) => createWorkflow(tx, scope(), "Empty"));
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name: "Empty", trigger: { type: "tag_added", tag: "empty" }, steps: [{ id: "a", type: "assign_owner", userIds: [], keepExisting: true }] }))).rejects.toThrow("Choose at least one person");
  });
});

describe("Set deal status", () => {
  it("marks the latest deal in the pipeline and fires deal-status automations", async () => {
    await as(owner, (tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New", "Paid"], allowDuplicateDeals: true }));
    await as(owner, (tx) => createPipeline(tx, scope(), { name: "Support", stages: ["Open"] }));
    const pipes = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const sales = pipes.find((p) => p.name === "Sales")!;
    const support = pipes.find((p) => p.name === "Support")!;
    const [salesNew] = await as(owner, (tx) => listStages(tx, subAccountId, sales.id));
    const [supportOpen] = await as(owner, (tx) => listStages(tx, subAccountId, support.id));

    // A follow-up automation on "won" in Sales.
    const followUp = await as(owner, (tx) => createWorkflow(tx, scope(), "Won follow-up"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, followUp, { name: "Won follow-up", trigger: { type: "opportunity_status_changed", pipelineId: sales.id, status: "won" }, steps: [{ id: "x", type: "add_tag", tag: "customer" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, followUp, "active"));

    const { id: wf, tag } = await workflow("Close", [
      { id: "a", type: "set_opportunity_status", pipelineId: sales.id, status: "won", lostReason: "" },
      { id: "b", type: "set_opportunity_status", pipelineId: support.id, status: "lost", lostReason: "No reply from {{contact.first_name}}" },
    ]);
    const dev = await contact("Dev", []);
    const old = await as(owner, (tx) => createOpportunity(tx, scope(), { contactId: dev, pipelineId: sales.id, stageId: salesNew!.id, title: "Old" }));
    await new Promise((r) => setTimeout(r, 5));
    const latest = await as(owner, (tx) => createOpportunity(tx, scope(), { contactId: dev, pipelineId: sales.id, stageId: salesNew!.id, title: "Latest" }, undefined, { allowDuplicate: true }));
    const ticket = await as(owner, (tx) => createOpportunity(tx, scope(), { contactId: dev, pipelineId: support.id, stageId: supportOpen!.id, title: "Ticket" }));
    await as(owner, (tx) => tx.update(contacts).set({ tags: [tag] }).where(eq(contacts.id, dev)));
    await runDueWorkflows(run);
    await runDueWorkflows(run); // the follow-up it started

    const status = async (id: string) => (await t.admin.select({ s: opportunities.status, r: opportunities.lostReason }).from(opportunities).where(eq(opportunities.id, id)))[0]!;
    expect(await status(latest.id)).toEqual({ s: "won", r: null });
    expect((await status(old.id)).s).toBe("open");
    expect(await status(ticket.id)).toEqual({ s: "lost", r: "No reply from Dev" });
    expect((await row(dev)).tags).toContain("customer");

    // No deal: skipped.
    const { id: wf2, tag: tag2 } = await workflow("No deal", [{ id: "a", type: "set_opportunity_status", pipelineId: "", status: "won", lostReason: "" }]);
    await contact("Nodeal", [tag2]);
    await runDueWorkflows(run);
    expect(await details(wf2)).toContain("Mark deal won: no deal");
    expect(await details(wf)).toContain("Mark deal won: done");
  });
});

describe("step labels", () => {
  it("describes the new steps", () => {
    expect(describeStep({ id: "a", type: "update_field", field: "first_name", value: "Asha" })).toBe("Set First name to “Asha”");
    expect(describeStep({ id: "a", type: "update_field", field: "points", value: " " })).toBe("Clear points");
    expect(describeStep({ id: "a", type: "assign_owner", userIds: ["x"], keepExisting: true })).toBe("Assign owner");
    expect(describeStep({ id: "a", type: "set_opportunity_status", pipelineId: "", status: "abandoned", lostReason: "" })).toBe("Mark deal abandoned");
    expect(describeStep({ id: "a", type: "add_note", body: "Hello" })).toBe("Add note: Hello");
  });
});
