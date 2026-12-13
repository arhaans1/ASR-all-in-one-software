import { calendars, funnels, funnelSteps, opportunities, pages, paymentAccounts, pipelineStages, products, withService, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  dealProductOptions,
  DUPLICATE_DEAL,
  DuplicateDealError,
  funnelListHealth,
  listFunnels,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";

// Opportunities: "already has an open deal here" when adding one, deal values from a product's price (Add deal and
// automations, 0920), and the funnels list's "Live, needs attention".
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
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function pipeline(name: string) {
  const id = await as((tx) => createPipeline(tx, { agencyId, subAccountId }, { name, stages: ["New", "Won"] }));
  const [stage] = await t.admin.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, id)).orderBy(asc(pipelineStages.position));
  return { id, stageId: stage!.id };
}
const contact = async (firstName: string) => (await as((tx) => createContact(tx, scope(), { firstName, email: `${firstName.toLowerCase()}-${randomUUID().slice(0, 6)}@example.com` }))).id;
async function product(name: string, amount: number, extra: Partial<typeof products.$inferInsert> = {}) {
  const [row] = await t.admin.insert(products).values({ agencyId, subAccountId, name, amount, ...extra }).returning({ id: products.id });
  return row!.id;
}
const dealsOf = (contactId: string) =>
  t.admin.select({ title: opportunities.title, value: opportunities.value, currency: opportunities.currency }).from(opportunities).where(eq(opportunities.contactId, contactId)).orderBy(asc(opportunities.createdAt));

describe("Add deal: a second open deal for the contact in the pipeline", () => {
  it("is refused with the existing deal (code duplicate_deal) unless asked for; other pipelines and closed deals don't count", async () => {
    const sales = await pipeline("Sales");
    const other = await pipeline("Renewals");
    const c = await contact("Asha");
    const first = await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Braces" }));

    const err = await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Braces again" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DuplicateDealError);
    const dupe = err as DuplicateDealError;
    expect(dupe.code).toBe(DUPLICATE_DEAL);
    expect(dupe.existing).toEqual({ id: first.id, title: "Braces", stageName: "New" });
    expect(dupe.message).toBe("This contact already has an open deal in this pipeline: “Braces” (New). Open it, or add another anyway.");

    // Deliberately: "Add anyway".
    await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Implants" }, undefined, { allowDuplicate: true }));
    const again = (await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Third" })).catch((e: unknown) => e)) as DuplicateDealError;
    expect(again.count).toBe(2);
    expect(again.existing.title).toBe("Implants");
    expect(again.message).toMatch(/already has 2 open deals in this pipeline, the newest “Implants” \(New\)/);

    // Another pipeline is fine; a won deal doesn't count.
    await as((tx) => createOpportunity(tx, scope(), { pipelineId: other.id, stageId: other.stageId, contactId: c, title: "Renewal" }));
    const d = await contact("Bala");
    const won = await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: d, title: "Old sale" }));
    await t.admin.update(opportunities).set({ status: "won" }).where(eq(opportunities.id, won.id));
    await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: d, title: "New sale" }));
    expect((await dealsOf(d)).map((x) => x.title)).toEqual(["Old sale", "New sale"]);
  });
});

describe("Add deal: the value from a product", () => {
  it("a value of 0 takes the product's price and currency; a value typed in wins; the picker lists active products", async () => {
    const sales = await pipeline("Products");
    const course = await product("Course", 249_900, { currency: "USD" });
    await product("Old course", 99_900, { status: "archived" });
    const c = await contact("Chitra");
    await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Course deal", value: 0, productId: course }));
    await as((tx) => createOpportunity(tx, scope(), { pipelineId: sales.id, stageId: sales.stageId, contactId: c, title: "Discounted", value: 1500, productId: course }, undefined, { allowDuplicate: true }));
    expect(await dealsOf(c)).toEqual([
      { title: "Course deal", value: "2499.00", currency: "USD" },
      { title: "Discounted", value: "1500.00", currency: "INR" },
    ]);
    const options = await as((tx) => dealProductOptions(tx, subAccountId));
    expect(options).toContainEqual({ id: course, name: "Course", value: 2499, currency: "USD" });
    expect(options.map((o) => o.name)).not.toContain("Old course");
  });
});

describe("automations: a deal made with no value gets one (0920)", () => {
  async function runWorkflow(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[], contactId: string, before?: (workflowId: string) => Promise<void>) {
    const wf = await as((tx) => createWorkflow(tx, scope(), name));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger, steps }));
    await before?.(wf);
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId})`);
    await runDueWorkflows(run);
    return wf;
  }
  const create = (p: { id: string; stageId: string }, value = 0): WorkflowStep[] => [{ id: "d", type: "create_opportunity", pipelineId: p.id, stageId: p.stageId, title: "{{contact.first_name}}", value }];

  it("Payment received: the paid order's amount", async () => {
    const p = await pipeline("Orders");
    const course = await product("Masterclass", 69_900);
    const c = await contact("Divya");
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
      values (${randomUUID()}, ${agencyId}, ${subAccountId}, ${course}, 'Masterclass', ${c}, 79900, 'INR', 'razorpay', ${`pl_${randomUUID()}`}, 'paid', now())`);
    await runWorkflow("Paid", { type: "order_paid", productId: course, productIds: [] } as WorkflowTrigger, create(p), c);
    expect(await dealsOf(c)).toEqual([{ title: "Divya", value: "799.00", currency: "INR" }]);
  });

  it("Appointment booked on a paid calendar: the calendar product's price", async () => {
    const p = await pipeline("Calls");
    const session = await product("Strategy session", 150_000);
    const [cal] = await t.admin.insert(calendars).values({ agencyId, subAccountId, name: "Paid call", productId: session }).returning({ id: calendars.id });
    const c = await contact("Esha");
    await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at)
      values (${agencyId}, ${subAccountId}, ${cal!.id}, ${c}, now() + interval '2 days', now() + interval '2 days 30 minutes')`);
    await runWorkflow("Booked", { type: "appointment_booked", calendarId: cal!.id, calendarIds: [] } as WorkflowTrigger, create(p), c);
    expect(await dealsOf(c)).toEqual([{ title: "Esha", value: "1500.00", currency: "INR" }]);
  });

  it("a funnel's automation: its checkout's product (else its offer product); a value in the step wins; others stay 0", async () => {
    const p = await pipeline("Funnel");
    const checkout = await product("Checkout offer", 99_900, { currency: "USD" });
    const offer = await product("Settings offer", 19_900);
    const c = await contact("Farah");
    const inFunnel = async (wf: string, withCheckout: boolean) => {
      const [f] = await t.admin
        .insert(funnels)
        .values({ agencyId, subAccountId, name: `F ${randomUUID().slice(0, 6)}`, type: "blank", settings: { offerProductId: offer }, assets: { workflowIds: [wf] } })
        .returning({ id: funnels.id });
      if (withCheckout) await t.admin.insert(funnelSteps).values({ agencyId, subAccountId, funnelId: f!.id, position: 1, key: "order", name: "Order", kind: "checkout", refId: checkout });
    };
    const tag = { type: "tag_added", tag: "never" } as WorkflowTrigger;
    await runWorkflow("Funnel checkout", tag, create(p), c, (wf) => inFunnel(wf, true));
    const d = await contact("Gita");
    await runWorkflow("Funnel offer", tag, create(p), d, (wf) => inFunnel(wf, false));
    const e = await contact("Hema");
    await runWorkflow("Funnel typed", tag, create(p, 250), e, (wf) => inFunnel(wf, true));
    const plain = await contact("Indu");
    await runWorkflow("No funnel", tag, create(p), plain);
    // Move deal to stage creates the deal the same way.
    const m = await contact("Jaya");
    await runWorkflow("Funnel move", tag, [{ id: "m", type: "move_opportunity", pipelineId: p.id, stageId: p.stageId, createIfMissing: true, title: "{{contact.first_name}}", forwardOnly: true, markWon: false }], m, (wf) => inFunnel(wf, true));

    expect(await dealsOf(c)).toEqual([{ title: "Farah", value: "999.00", currency: "USD" }]);
    expect(await dealsOf(d)).toEqual([{ title: "Gita", value: "199.00", currency: "INR" }]);
    expect(await dealsOf(e)).toEqual([{ title: "Hema", value: "250.00", currency: "INR" }]);
    expect(await dealsOf(plain)).toEqual([{ title: "Indu", value: "0.00", currency: "INR" }]);
    expect(await dealsOf(m)).toEqual([{ title: "Jaya", value: "999.00", currency: "USD" }]);
  });
});

describe("funnels list: Live, needs attention", () => {
  it("lists unpublished and placeholder pages and a checkout that can't take payments, for live funnels only, in a few queries", async () => {
    const page = async (title: string, live: Record<string, unknown> | null) => {
      const [row] = await t.admin
        .insert(pages)
        .values({ agencyId, subAccountId, title, slug: `${title.toLowerCase().replace(/\W+/g, "-")}-${randomUUID().slice(0, 6)}`, content: {}, publishedContent: live, publishedAt: live ? new Date() : null } as typeof pages.$inferInsert)
        .returning({ id: pages.id });
      return row!.id;
    };
    const funnel = async (name: string, status: "draft" | "published", steps: { name: string; kind: "page" | "checkout"; pageId?: string; refId?: string }[], settings: Record<string, unknown> = {}) => {
      const [f] = await t.admin.insert(funnels).values({ agencyId, subAccountId, name, type: "blank", status, settings }).returning({ id: funnels.id });
      let position = 0;
      for (const s of steps) await t.admin.insert(funnelSteps).values({ agencyId, subAccountId, funnelId: f!.id, position: position++, key: `k${position}`, name: s.name, kind: s.kind, pageId: s.pageId ?? null, refId: s.refId ?? null });
      return f!.id;
    };
    const sellable = await product("Sold via Razorpay", 49_900);
    const archived = await product("Archived offer", 49_900, { status: "archived" });
    const fine = await funnel("Fine", "published", [{ name: "Landing", kind: "page", pageId: await page("Fine landing", { sections: [{ heading: "Grow your clinic [FREE]" }] }) }]);
    const broken = await funnel("Broken", "published", [
      { name: "Sales page", kind: "page", pageId: await page("Sales", { sections: [{ heading: "[EDIT] Your headline", list: ["a", "b"] }] }) },
      { name: "Thank you", kind: "page", pageId: await page("Thanks", null) },
      { name: "Order", kind: "checkout", refId: sellable },
    ]);
    const old = await funnel("Archived checkout", "published", [], { offerProductId: archived });
    const draft = await funnel("Draft", "draft", [{ name: "Draft page", kind: "page", pageId: await page("Draft page", null) }]);

    const list = await as((tx) => listFunnels(tx, subAccountId));
    const health = await as((tx) => funnelListHealth(tx, subAccountId, list, { gateways: true }));
    expect(health[fine]).toBeUndefined();
    expect(health[draft]).toBeUndefined();
    expect(health[broken]).toEqual([
      "Page “Sales page” still shows placeholder text ([EDIT])",
      "Page “Thank you” isn't published",
      "No payment gateway is connected, so the checkout can't take payments",
    ]);
    expect(health[old]).toEqual(["The checkout's product “Archived offer” is archived, so it can't be bought"]);

    // Without the gateway check (people who can't see the connected gateways).
    const noGateways = await as((tx) => funnelListHealth(tx, subAccountId, list, { gateways: false }));
    expect(noGateways[broken]).toHaveLength(2);

    // A connected gateway that isn't the product's.
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId, provider: "stripe", encryptedSecret: "x", keyHint: "…1234" });
    const again = await as((tx) => funnelListHealth(tx, subAccountId, list, { gateways: true }));
    expect(again[broken]).toContain("The checkout uses Razorpay, which isn't connected");
  });
});
