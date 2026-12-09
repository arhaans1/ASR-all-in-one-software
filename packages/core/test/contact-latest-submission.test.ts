import { contacts, opportunities, pipelineStages, withAnon, withService, withUser, type UserTx } from "@asr/db";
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

// Contacts follow their latest submission, and a paid order gives its deal the amount (migration 0848).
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
    await workflow("W2 Paid", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}: Paid VSL Strategy Call" });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asr", email: "buyer@example.com" }))).id;
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stage("Registered"), contactId: c, title: "ASR Test: Paid VSL Strategy Call", value: "0" });

    await pay(c, prod, 900);
    const [d] = await deals(c);
    expect(d).toMatchObject({ stageId: p.stage("Paid"), title: "Asr: Paid VSL Strategy Call", value: "9.00", currency: "INR", status: "open", wonAt: null });
  });

  it("a deal made on a won stage is won, with paise kept; other automations' moves leave value and title alone", async () => {
    const p = await pipeline("Sales", ["New", "Closed Won"]);
    const prod = await product("Coaching");
    await workflow("Bought", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Closed Won"), createIfMissing: true, title: "{{contact.name}}: {{funnel.event_title}}" });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", lastName: "S", email: "bala-buyer@example.com" }))).id;

    await pay(c, prod, 249950);
    let [d] = await deals(c);
    // The empty {{funnel.event_title}} leaves no stray ": ".
    expect(d).toMatchObject({ stageId: p.stage("Closed Won"), title: "Bala S", value: "2499.50", status: "won" });
    expect(d!.wonAt).not.toBeNull();

    // A tag automation moving the deal back keeps its value and title (no paid order behind it).
    await workflow("Tagged", { type: "tag_added", tag: "reopen" }, { id: "m", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("New"), createIfMissing: false, title: "Something else" });
    await t.admin.execute(sql`update contacts set tags = tags || '{reopen}' where id = ${c}`);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'reopen')`);
    await runDueWorkflows(run);
    [d] = await deals(c);
    expect(d).toMatchObject({ stageId: p.stage("New"), title: "Bala S", value: "2499.50" });
  });

  it("an Order paid run for another product's order doesn't take its amount", async () => {
    const p = await pipeline("Other", ["Paid"]);
    const prod = await product("Book");
    const other = await product("Course");
    await workflow("Any buyer", { type: "order_paid", productId: prod }, { id: "d", type: "move_opportunity", pipelineId: p.id, stageId: p.stage("Paid"), createIfMissing: true, title: "{{contact.name}}" });
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev-buyer@example.com" }))).id;
    await pay(c, other, 500);
    expect(await deals(c)).toHaveLength(0);
    await pay(c, prod, 1500);
    const [d] = await deals(c);
    expect(d).toMatchObject({ title: "Dev", value: "15.00", status: "open" });
  });
});
