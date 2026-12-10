import { contacts, opportunities, pipelineStages, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { readFileSync } from "node:fs";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  createAgency,
  createContact,
  createForm,
  createHtmlPage,
  createPipeline,
  createProduct,
  createSubAccount,
  createWorkflow,
  getForm,
  instantiateFunnelTemplate,
  newField,
  publishPage,
  runDueWorkflows,
  saveForm,
  saveWorkflow,
  setFormStatus,
  setWorkflowStatus,
  submitForm,
  submitSiteForm,
  type WorkflowStep,
} from "../src";

// Contacts follow their latest submission, and a paid order gives its deal the amount (migration 0848). Deals only move
// forward from a registration, and "Move deal" can mark them won (0850); every template move only goes forward, and a
// lost deal always moves (0851).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let nameForm: string;
let emailForm: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

async function makeForm(name: string, fields: ReturnType<typeof newField>[]) {
  const id = await as((tx) => createForm(tx, scope(), name));
  const form = (await as((tx) => getForm(tx, subAccountId, id)))!;
  await as((tx) => saveForm(tx, subAccountId, id, { name, fields, settings: { ...form.settings, validateLeads: false, saveAnswers: false } }));
  await as((tx) => setFormStatus(tx, subAccountId, id, "active"));
  return id;
}
const contactByEmail = async (email: string) =>
  (await t.admin.select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName, phone: contacts.phone }).from(contacts).where(eq(contacts.email, email)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Get Paid Clients" }));
  nameForm = await makeForm("Strategy call", [newField("full_name", "n"), newField("email", "e"), newField("phone", "p")]);
  emailForm = await makeForm("Newsletter", [newField("email", "e")]);
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("a form submission's name replaces the contact's", () => {
  it("first and last name both: a one-word name clears the old last name; a form without a name keeps it", async () => {
    await visitor((tx) => submitForm(tx, nameForm, { n: "Asr Srivastv", e: "asr@example.com", p: "+919800000001" }, {}, {}));
    expect(await contactByEmail("asr@example.com")).toMatchObject({ first: "Asr", last: "Srivastv" });

    await visitor((tx) => submitForm(tx, nameForm, { n: "Asr", e: "asr@example.com", p: "+919800000002" }, {}, {}));
    expect(await contactByEmail("asr@example.com")).toMatchObject({ first: "Asr", last: null, phone: "+919800000002" });

    await visitor((tx) => submitForm(tx, nameForm, { n: "Priya Devi Sharma", e: "asr@example.com" }, {}, {}));
    expect(await contactByEmail("asr@example.com")).toMatchObject({ first: "Priya", last: "Devi Sharma" });

    // No name on this form: the name stays.
    await visitor((tx) => submitForm(tx, emailForm, { e: "asr@example.com" }, {}, {}));
    expect(await contactByEmail("asr@example.com")).toMatchObject({ first: "Priya", last: "Devi Sharma" });
  });

  it("the two-step form's first step and website (HTML) page forms do the same", async () => {
    await visitor((tx) => submitForm(tx, nameForm, { n: "Ravi Kumar", e: "ravi@example.com" }, {}, {}));
    await t.admin.execute(sql`update public.forms set settings = settings || '{"saveFirstStep": true}'::jsonb where id = ${nameForm}`);
    await visitor((tx) => tx.execute(sql`select app.save_form_lead(${nameForm}::uuid, '{"first_name":"Ravi","email":"ravi@example.com"}'::jsonb, '{}'::jsonb)`));
    expect(await contactByEmail("ravi@example.com")).toMatchObject({ first: "Ravi", last: null });
    // A first step without the name leaves it alone.
    await visitor((tx) => submitForm(tx, nameForm, { n: "Ravi Kumar", e: "ravi@example.com" }, {}, {}));
    await visitor((tx) => tx.execute(sql`select app.save_form_lead(${nameForm}::uuid, '{"email":"ravi@example.com"}'::jsonb, '{}'::jsonb)`));
    expect(await contactByEmail("ravi@example.com")).toMatchObject({ first: "Ravi", last: "Kumar" });
    await t.admin.execute(sql`update public.forms set settings = settings - 'saveFirstStep' where id = ${nameForm}`);

    const { id: pageId } = await as((tx) => createHtmlPage(tx, scope(), { title: "Offer", html: '<form method="post" action="{{form_action}}"><input name="name"><input name="email"></form>' }));
    await as((tx) => publishPage(tx, subAccountId, pageId));
    await visitor((tx) => submitSiteForm(tx, pageId, { name: "Meena Iyer", email: "meena@example.com" }));
    await visitor((tx) => submitSiteForm(tx, pageId, { name: "Meena", email: "meena@example.com" }));
    expect(await contactByEmail("meena@example.com")).toMatchObject({ first: "Meena", last: null });
  });

  it("bookings, chats, inbound messages and checkouts still only fill in what's missing", async () => {
    await visitor((tx) => submitForm(tx, nameForm, { n: "Kiran Rao", e: "kiran@example.com" }, {}, {}));
    await t.admin.execute(sql`select app.upsert_public_contact(${agencyId}::uuid, ${subAccountId}::uuid, '{"first_name":"Kiran","email":"kiran@example.com"}'::jsonb, '{}', 'Chat')`);
    expect(await contactByEmail("kiran@example.com")).toMatchObject({ first: "Kiran", last: "Rao" });
    // Visitors can't call either version directly.
    for (const replace of [sql`, true`, sql``]) {
      const err = await visitor((tx) => tx.execute(sql`select app.upsert_public_contact(${agencyId}::uuid, ${subAccountId}::uuid, '{"first_name":"X","email":"kiran@example.com"}'::jsonb, '{}', 'x'${replace})`)).then(
        () => null,
        (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
      );
      expect(err).toMatch(/permission denied/);
    }
  });
});

describe("visitor_id follows the latest submission", () => {
  it("visitor_id is the latest; first_visitor_id keeps the first (also for contacts from before 0848)", async () => {
    const vid1 = "11111111-1111-4111-8111-111111111111";
    const vid2 = "22222222-2222-4222-8222-222222222222";
    const vid3 = "33333333-3333-4333-8333-333333333333";
    await visitor((tx) => submitForm(tx, nameForm, { n: "Vid One", e: "vid@example.com" }, {}, {}, { visitor_id: vid1, session_id: "s1" }));
    const cf = async () => (await t.admin.select({ cf: contacts.customFields }).from(contacts).where(eq(contacts.email, "vid@example.com")))[0]!.cf as Record<string, string>;
    expect(await cf()).toMatchObject({ visitor_id: vid1, first_visitor_id: vid1, session_id: "s1" });
    await visitor((tx) => submitForm(tx, nameForm, { n: "Vid One", e: "vid@example.com" }, {}, {}, { visitor_id: vid2, session_id: "s2" }));
    expect(await cf()).toMatchObject({ visitor_id: vid2, first_visitor_id: vid1, session_id: "s2" });
    // No visitor id this time (another device without cookies): both stay.
    await visitor((tx) => submitForm(tx, nameForm, { n: "Vid One", e: "vid@example.com" }, {}, {}, { session_id: "s3" }));
    expect(await cf()).toMatchObject({ visitor_id: vid2, first_visitor_id: vid1 });

    // A contact saved before 0848 has only visitor_id (its first): it becomes first_visitor_id on the next update.
    await t.admin.execute(sql`update contacts set custom_fields = (custom_fields - 'first_visitor_id') || ${JSON.stringify({ visitor_id: vid1 })}::jsonb where email = 'vid@example.com'`);
    await visitor((tx) => submitForm(tx, nameForm, { n: "Vid One", e: "vid@example.com" }, {}, {}, { visitor_id: vid3 }));
    expect(await cf()).toMatchObject({ visitor_id: vid3, first_visitor_id: vid1 });
  });
});

describe("Move deal in an Order paid automation", () => {
  async function pipeline(name: string, stages: string[]) {
    const id = await as((tx) => createPipeline(tx, { agencyId, subAccountId }, { name, stages }));
    const rows = await t.admin.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.pipelineId, id)).orderBy(asc(pipelineStages.position));
    return { id, stage: (n: string) => rows.find((r) => r.name === n)!.id };
  }
  async function product(name: string) {
    return as((tx) => createProduct(tx, { agencyId, subAccountId }, { name, description: null, price: 900, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null }));
  }
  async function workflow(name: string, trigger: Record<string, unknown>, step: WorkflowStep) {
    const wf = await as((tx) => createWorkflow(tx, scope(), name));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: trigger as never, steps: [step] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    return wf;
  }
  async function pay(contactId: string, productId: string, amount: number) {
    const id = crypto.randomUUID();
    await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status)
      values (${id}, ${agencyId}, ${subAccountId}, ${productId}, 'Strategy call', ${contactId}, ${amount}, 'INR', 'payu', ${`ref-${id}`}, 'pending')`);
    await t.admin.execute(sql`update public.orders set status = 'paid', paid_at = now() where id = ${id}`);
    await runDueWorkflows(run);
  }
  const deals = async (contactId: string) => t.admin.select().from(opportunities).where(eq(opportunities.contactId, contactId));

  it("the deal gets the order's amount in rupees and a fresh title from the current name; stays open on a stage that isn't won", async () => {
    const p = await pipeline("Paid VSL", ["Registered", "Paid", "Watched", "Booked"]);
    const prod = await product("Strategy call ₹9");
    await workflow("W2 Paid", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}: Paid VSL Strategy Call", forwardOnly: false, markWon: false });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asr", email: "buyer@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Registered"), contactId: c, title: "ASR Test: Paid VSL Strategy Call", value: "0" });

    await pay(c, prod, 900);
    const [d] = await deals(c);
    expect(d).toMatchObject({ stageId: p.stage("Paid"), title: "Asr: Paid VSL Strategy Call", value: "9.00", currency: "INR", status: "open", wonAt: null });
  });

  it("a deal made on a won stage is won, with paise kept; other automations' moves leave value and title alone", async () => {
    const p = await pipeline("Sales", ["New", "Closed Won"]);
    const prod = await product("Coaching");
    await workflow("Bought", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Closed Won"), createIfMissing: true, title: "{{contact.name}}: {{funnel.event_title}}", forwardOnly: false, markWon: false });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", lastName: "S", email: "bala-buyer@example.com" }))).id;

    await pay(c, prod, 249950);
    let [d] = await deals(c);
    // The empty {{funnel.event_title}} leaves no stray ": ".
    expect(d).toMatchObject({ stageId: p.stage("Closed Won"), title: "Bala S", value: "2499.50", status: "won" });
    expect(d!.wonAt).not.toBeNull();

    // A tag automation moving the deal back keeps its value and title (no paid order behind it).
    await workflow("Tagged", { type: "tag_added", tag: "reopen" }, { id: "m", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("New"), createIfMissing: false, title: "Something else", forwardOnly: false, markWon: false });
    await t.admin.execute(sql`update contacts set tags = tags || '{reopen}' where id = ${c}`);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'reopen')`);
    await runDueWorkflows(run);
    [d] = await deals(c);
    expect(d).toMatchObject({ stageId: p.stage("New"), title: "Bala S", value: "2499.50" });
  });

  it("a paid buyer who registers again stays in Paid (only forward); a move without the option still goes back", async () => {
    const p = await pipeline("Paid VSL 2", ["Registered", "Paid", "Watched", "Booked"]);
    const prod = await product("Strategy call ₹9 (2)");
    const w1 = await workflow("W1 Registered", { type: "form_submitted", formId: nameForm }, { id: "w1-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Registered"), createIfMissing: true, title: "{{contact.name}}: Paid VSL", forwardOnly: true, markWon: false });
    await t.admin.execute(sql`update workflows set allow_reentry = true where id = ${w1}`);
    await workflow("W2 Paid", { type: "order_paid", productId: prod }, { id: "w2-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}: Paid VSL", forwardOnly: true, markWon: true });

    await visitor((tx) => submitForm(tx, nameForm, { n: "Yash Buyer", e: "again@example.com" }, {}, {}, {}));
    await runDueWorkflows(run);
    const c = (await contactByEmail("again@example.com")).id;
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Registered"), status: "open" });

    // Paid: the "Paid" stage isn't named "Won", the step marks it won (with the order's amount).
    await pay(c, prod, 900);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Paid"), status: "won", value: "9.00" });
    expect((await deals(c))[0]!.wonAt).not.toBeNull();

    // The form again (re-entry is on): W1 runs, the deal stays in Paid and won.
    await visitor((tx) => submitForm(tx, nameForm, { n: "Yash Buyer", e: "again@example.com" }, {}, {}, {}));
    await runDueWorkflows(run);
    const all = await deals(c);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ stageId: p.stage("Paid"), status: "won", value: "9.00" });
    const [ev] = (await t.admin.execute(sql`select detail from workflow_events where workflow_id = ${w1} and contact_id = ${c} and kind = 'step' order by created_at desc limit 1`)) as unknown as { detail: string }[];
    expect(ev!.detail).toContain("kept in its later stage");

    // A later stage still moves forward from there.
    await workflow("W3 Watched", { type: "tag_added", tag: "watched-2" }, { id: "w3-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Watched"), createIfMissing: false, title: "", forwardOnly: true, markWon: false });
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'watched-2')`);
    await runDueWorkflows(run);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Watched"), status: "won" });

    // Without "only forward" a move goes back, as before.
    await workflow("Back", { type: "tag_added", tag: "back-2" }, { id: "b", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Registered"), createIfMissing: false, title: "", forwardOnly: false, markWon: false });
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'back-2')`);
    await runDueWorkflows(run);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Registered") });
  });

  it("re-submitting while the W1 run is still active starts no run and leaves the paid deal alone; a finished run's re-entry keeps it", async () => {
    const p = await pipeline("Paid VSL 4", ["Registered", "Paid", "Watched", "Booked"]);
    const prod = await product("Strategy call ₹9 (4)");
    const form = await makeForm("Strategy call 4", [newField("full_name", "n"), newField("email", "e")]);
    const w1 = await as((tx) => createWorkflow(tx, scope(), "W1 Registered (waits)"));
    await as((tx) => saveWorkflow(tx, subAccountId, w1, { name: "W1 Registered (waits)", trigger: { type: "form_submitted", formId: form } as never, steps: [
      { id: "w1-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Registered"), createIfMissing: true, title: "{{contact.name}}", forwardOnly: true, markWon: false },
      { id: "w1-wait", type: "wait", amount: 1, unit: "days" },
    ] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, w1, "active"));
    await workflow("W2 Paid (4)", { type: "order_paid", productId: prod }, { id: "w2-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}", forwardOnly: true, markWon: true });
    const runs = async (c: string) => ((await t.admin.execute(sql`select status from workflow_enrollments where workflow_id = ${w1} and contact_id = ${c} order by enrolled_at`)) as unknown as { status: string }[]).map((r) => r.status);

    await visitor((tx) => submitForm(tx, form, { n: "Active Run", e: "active-run@example.com" }, {}, {}, {}));
    await runDueWorkflows(run);
    const c = (await contactByEmail("active-run@example.com")).id;
    await pay(c, prod, 900);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Paid"), status: "won" });
    expect(await runs(c)).toEqual(["active"]);

    // Still waiting: the form again starts nothing, the deal stays in Paid.
    await visitor((tx) => submitForm(tx, form, { n: "Active Run", e: "active-run@example.com" }, {}, {}, {}));
    await runDueWorkflows(run);
    expect(await runs(c)).toEqual(["active"]);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Paid"), status: "won" });

    // The run ends; the form again starts a new run, whose move keeps the deal in Paid.
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 minute' where workflow_id = ${w1} and contact_id = ${c}`);
    await runDueWorkflows(run);
    await visitor((tx) => submitForm(tx, form, { n: "Active Run", e: "active-run@example.com" }, {}, {}, {}));
    await runDueWorkflows(run);
    expect(await runs(c)).toHaveLength(2);
    expect(await deals(c)).toHaveLength(1);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Paid"), status: "won" });
  });

  it("a lost deal isn't further along: registering again brings it back, from a lost status or a stage named Lost", async () => {
    const p = await pipeline("Calls 5", ["Applied", "Call booked", "Won", "Lost"]);
    const w1 = await workflow("W1 Applied (5)", { type: "tag_added", tag: "applied-5" }, { id: "w1-deal", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Applied"), createIfMissing: true, title: "{{contact.name}}", forwardOnly: true, markWon: false });
    await t.admin.execute(sql`update workflows set allow_reentry = true where id = ${w1}`);
    const again = async (c: string) => {
      await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'applied-5')`);
      await runDueWorkflows(run);
      await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${w1} and contact_id = ${c}`);
    };
    const inLost = (await as((tx) => createContact(tx, scope(), { firstName: "Lost", email: "lost-stage@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Lost"), contactId: inLost, title: "Lost", value: "0" });
    const markedLost = (await as((tx) => createContact(tx, scope(), { firstName: "Marked", email: "lost-status@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Call booked"), contactId: markedLost, title: "Marked", value: "0", status: "lost", lostReason: "No budget" });
    const booked = (await as((tx) => createContact(tx, scope(), { firstName: "Booked", email: "still-booked@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Call booked"), contactId: booked, title: "Booked", value: "0" });

    for (const c of [inLost, markedLost, booked]) await again(c);
    expect((await deals(inLost))[0]).toMatchObject({ stageId: p.stage("Applied") });
    expect((await deals(markedLost))[0]).toMatchObject({ stageId: p.stage("Applied") });
    expect((await deals(booked))[0]).toMatchObject({ stageId: p.stage("Call booked") });
  });

  it("mark as won works without an order and on a deal it creates", async () => {
    const p = await pipeline("Calls", ["Booked", "Closed"]);
    await workflow("Closed", { type: "tag_added", tag: "closed-3" }, { id: "w", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Closed"), createIfMissing: true, title: "{{contact.name}}", forwardOnly: false, markWon: true });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Mira", email: "mira-won@example.com" }))).id;
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'closed-3')`);
    await runDueWorkflows(run);
    const [d] = await deals(c);
    expect(d).toMatchObject({ stageId: p.stage("Closed"), title: "Mira", status: "won", value: "0.00" });
    expect(d!.wonAt).not.toBeNull();
  });

  it("the Paid VSL template: registration and payment only move forward, the payment marks the deal won; 0850 does the same for funnels made before", async () => {
    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Forward VSL", settings: { price: "₹99", videoUrl: "https://youtu.be/dQw4w9WgXcQ", bookAfterMinutes: 2 } }));
    const [row] = (await t.admin.execute(sql`select assets from funnels where id = ${f.id}`)) as unknown as { assets: { workflows: Record<string, string> } }[];
    const ids = row!.assets.workflows;
    const moveOf = async (key: string) => {
      const [w] = (await t.admin.execute(sql`select steps from workflows where id = ${ids[key]!}`)) as unknown as { steps: Record<string, unknown>[] }[];
      return w!.steps.find((s) => s.type === "move_opportunity")!;
    };
    expect(await moveOf("registered")).toMatchObject({ id: "w1-deal", forwardOnly: true, markWon: false });
    expect(await moveOf("paid")).toMatchObject({ id: "w2-deal", forwardOnly: true, markWon: true });
    expect(await moveOf("watched")).toMatchObject({ id: "w3-deal", createIfMissing: false, forwardOnly: true, markWon: false });
    expect(await moveOf("booked")).toMatchObject({ id: "w4-deal", createIfMissing: false, forwardOnly: true });

    // As a funnel made before 0850 stored them (no options); the migration's update turns them on.
    await t.admin.execute(sql`update workflows set steps = (select jsonb_agg(s - 'forwardOnly' - 'markWon' order by i) from jsonb_array_elements(steps) with ordinality t(s, i)) where id in (${sql.join(Object.values(ids).map((i) => sql`${i}::uuid`), sql`, `)})`);
    expect(await moveOf("paid")).not.toHaveProperty("markWon");
    const migration = readFileSync(new URL("../../db/migrations/0850_deal_forward_won.sql", import.meta.url), "utf8").split("--> statement-breakpoint");
    await t.admin.execute(sql.raw(migration[migration.length - 1]!));
    expect(await moveOf("registered")).toMatchObject({ forwardOnly: true });
    expect(await moveOf("paid")).toMatchObject({ forwardOnly: true, markWon: true });
    expect(await moveOf("watched")).not.toHaveProperty("forwardOnly");
    // 0851: every template move only goes forward too (W3 Watched, W4 Booked).
    const m0851 = readFileSync(new URL("../../db/migrations/0851_deal_forward_templates.sql", import.meta.url), "utf8").split("--> statement-breakpoint");
    await t.admin.execute(sql.raw(m0851[m0851.length - 1]!));
    expect(await moveOf("watched")).toMatchObject({ forwardOnly: true });
    expect(await moveOf("booked")).toMatchObject({ forwardOnly: true });
    expect(await moveOf("paid")).toMatchObject({ forwardOnly: true, markWon: true });
    // Its other steps are untouched, and the old steps are in the version history.
    const [v] = (await t.admin.execute(sql`select count(*)::int as n from workflow_versions where workflow_id = ${ids.paid!}`)) as unknown as { n: number }[];
    expect(v!.n).toBeGreaterThan(0);
  });

  it("call funnels: booking again after a no-show still comes back to Call booked (template and 0851)", async () => {
    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "vsl_call", name: "Back VSL call", settings: {} }));
    const [row] = (await t.admin.execute(sql`select assets from funnels where id = ${f.id}`)) as unknown as { assets: { workflows: Record<string, string> } }[];
    const wfIds = Object.values(row!.assets.workflows);
    const moves = async () => {
      const rows = (await t.admin.execute(sql`select steps from workflows where id in (${sql.join(wfIds.map((i) => sql`${i}::uuid`), sql`, `)})`)) as unknown as { steps: Record<string, unknown>[] }[];
      return Object.fromEntries(rows.flatMap((r) => r.steps.filter((s) => s.type === "move_opportunity").map((s) => [s.id as string, s.forwardOnly])));
    };
    const expected = { "w1-deal": true, "w2-deal": false, "w3-deal": true, "w4-deal": true, "w5-deal": true };
    expect(await moves()).toEqual(expected);
    // Stored the other way round (as after 0850, or before it): 0851 sets them to the template's.
    await t.admin.execute(sql`update workflows set steps = (select jsonb_agg(case when s->>'type' = 'move_opportunity' then s || jsonb_build_object('forwardOnly', s->>'id' = 'w2-deal') else s end order by i) from jsonb_array_elements(steps) with ordinality t(s, i)) where id in (${sql.join(wfIds.map((i) => sql`${i}::uuid`), sql`, `)})`);
    const m0851 = readFileSync(new URL("../../db/migrations/0851_deal_forward_templates.sql", import.meta.url), "utf8").split("--> statement-breakpoint");
    await t.admin.execute(sql.raw(m0851[m0851.length - 1]!));
    expect(await moves()).toEqual(expected);
  });

  it("only forward is the default for new Move deal steps; 0852 keeps steps saved without it as they were", async () => {
    const p = await pipeline("Default fwd", ["New", "Booked"]);
    const step = { id: "m", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("New"), createIfMissing: true, title: "{{contact.name}}" } as unknown as WorkflowStep;
    const wf = await workflow("New step", { type: "tag_added", tag: "default-fwd" }, step);
    const stored = async () => ((await t.admin.execute(sql`select steps from workflows where id = ${wf}`)) as unknown as { steps: Record<string, unknown>[] }[])[0]!.steps[0]!;
    expect(await stored()).toMatchObject({ forwardOnly: true, markWon: false });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Def", email: "default-fwd@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Booked"), contactId: c, title: "Def", value: "0" });
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'default-fwd')`);
    await runDueWorkflows(run);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("Booked") });

    // A step stored before the default changed (no forwardOnly): 0852 writes false, so it still moves back.
    await t.admin.execute(sql`update workflows set steps = jsonb_build_array((steps->0) - 'forwardOnly') where id = ${wf}`);
    const m = readFileSync(new URL("../../db/migrations/0852_move_forward_default.sql", import.meta.url), "utf8");
    await t.admin.execute(sql.raw(m));
    expect(await stored()).toMatchObject({ forwardOnly: false });
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${wf}`);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'default-fwd')`);
    await runDueWorkflows(run);
    expect((await deals(c))[0]).toMatchObject({ stageId: p.stage("New") });
  });

  it("an Order paid run for another product's order doesn't take its amount", async () => {
    const p = await pipeline("Other", ["Paid"]);
    const prod = await product("Book");
    const other = await product("Course");
    await workflow("Any buyer", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}", forwardOnly: false, markWon: false });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev-buyer@example.com" }))).id;
    await pay(c, other, 500);
    expect(await deals(c)).toHaveLength(0);
    await pay(c, prod, 1500);
    const [d] = await deals(c);
    expect(d).toMatchObject({ title: "Dev", value: "15.00", status: "open" });
  });
});
