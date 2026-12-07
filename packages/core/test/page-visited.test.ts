import { contacts, workflowEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { checkTrigger, createAgency, createContact, createSubAccount, createWorkflow, recordPageView, saveWorkflow, setWorkflowStatus, type WorkflowTrigger } from "../src";

/** The "Visited a page" trigger (docs/AUTOMATIONS-MCP.md "Visited a page"). */
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

async function page(sub: string, slug: string, published = true) {
  const [r] = await t.admin.execute<{ id: string }>(sql`insert into pages (agency_id, sub_account_id, title, slug, content, published_at)
    values (${agencyId}, ${sub}, ${slug}, ${slug}, '{"sections": []}'::jsonb, ${published ? sql`now()` : null}) returning id`);
  return r!.id;
}
async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
async function contactWithVisitor(email: string, visitorId: string) {
  const id = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email }))).id;
  await t.admin.update(contacts).set({ customFields: { visitor_id: visitorId } }).where(eq(contacts.id, id));
  return id;
}
const enrolled = async (workflowId: string) =>
  (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).map((r) => r.c);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Visited a page trigger", () => {
  it("starts a known contact's automations on their first view of the page that day, for that page or any page", async () => {
    const sales = await page(subAccountId, "sales");
    const thanks = await page(subAccountId, "thanks");
    const draft = await page(subAccountId, "draft", false);
    const onSales = await workflow("Visited sales page", { type: "page_visited", pageId: sales });
    const onAny = await workflow("Visited any page", { type: "page_visited", pageId: null });
    const vid = randomUUID();
    const ravi = await contactWithVisitor("ravi@example.com", vid);

    await recordPageView(service, thanks, vid);
    expect(await enrolled(onSales)).toEqual([]);
    expect(await enrolled(onAny)).toEqual([ravi]);

    await recordPageView(service, sales, vid.toUpperCase());
    expect(await enrolled(onSales)).toEqual([ravi]);
    expect(await enrolled(onAny)).toEqual([ravi]); // still running: not started twice

    // Later views the same day don't start it again, even once the first run is over.
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${onSales}`);
    await recordPageView(service, sales, vid);
    expect(await enrolled(onSales)).toEqual([ravi]);
    // The next day's first view does.
    await t.admin.execute(sql`update page_visits set day = day - 1 where page_id = ${sales}`);
    await recordPageView(service, sales, vid);
    expect((await enrolled(onSales)).length).toBe(2);

    // Drafts, unknown visitors and paused automations: nothing.
    const before = (await enrolled(onAny)).length;
    await recordPageView(service, draft, vid);
    await recordPageView(service, thanks, randomUUID());
    expect((await enrolled(onAny)).length).toBe(before);
    await as((tx) => setWorkflowStatus(tx, subAccountId, onSales, "paused"));
    await t.admin.execute(sql`delete from workflow_enrollments`);
    await t.admin.execute(sql`update page_visits set day = day - 1`);
    await recordPageView(service, sales, vid);
    expect(await enrolled(onSales)).toEqual([]);
    expect(await enrolled(onAny)).toEqual([ravi]);
    // The views are still counted for funnel stats.
    const [v] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from page_visits where page_id = ${sales}`);
    expect(v!.n).toBeGreaterThan(0);
  });

  it("only matches contacts in the page's own account", async () => {
    const elsewhere = await page(otherSub, "elsewhere");
    const onAny = await workflow("Any page again", { type: "page_visited", pageId: null });
    const vid = randomUUID();
    await contactWithVisitor("priya@example.com", vid);
    await recordPageView(service, elsewhere, vid);
    expect(await enrolled(onAny)).toEqual([]);
  });

  it("checks the trigger: page id or any", () => {
    expect(checkTrigger({ type: "page_visited" })).toEqual({ type: "page_visited", pageId: null });
    expect(checkTrigger({ type: "page_visited", pageId: "p1" })).toEqual({ type: "page_visited", pageId: "p1" });
  });

  it("is only callable by the app's server steps", async () => {
    const [r] = await t.admin.execute<{ anon: boolean; auth: boolean; svc: boolean }>(sql`select
      has_function_privilege('anon', 'app.page_visited(uuid, uuid)', 'execute') as anon,
      has_function_privilege('authenticated', 'app.page_visited(uuid, uuid)', 'execute') as auth,
      has_function_privilege('app_service', 'app.page_visited(uuid, uuid)', 'execute') as svc`);
    expect(r).toEqual({ anon: false, auth: false, svc: true });
  });
});
