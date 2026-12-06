import { contacts, orders, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createProduct, createSubAccount, createWorkflow, runAbandonedCheckoutTriggers, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput } from "../src";

// "Checkout abandoned" trigger (0330): details filled in on a checkout, not paid after X minutes.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const product = (name: string) =>
  as((tx) => createProduct(tx, { agencyId, subAccountId }, { name, price: 1999, description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR", provider: "razorpay" }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  process.env.APP_URL ??= "https://app.example.com";
});

afterAll(async () => {
  await t?.cleanup();
});

async function order(productId: string, name: string, email: string, minutesAgo: number, status: "pending" | "paid" = "pending") {
  const id = randomUUID();
  await t.admin.insert(orders).values({
    id, agencyId, subAccountId, productId, productName: "Course", amount: 199900, currency: "INR", provider: "razorpay", providerRef: `order_${id.slice(0, 8)}`, status,
    customer: { name, email, phone: "" }, createdAt: new Date(Date.now() - minutesAgo * 60_000),
  });
  return id;
}

describe("Checkout abandoned", () => {
  it("starts once per abandoned order for the person's latest unpaid try, with {{order.*}} merge fields", async () => {
    const course = await product("Course");
    const other = await product("Other");
    const wf = await as((tx) => createWorkflow(tx, scope(), "Recover"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Recover",
        trigger: { type: "checkout_abandoned", productId: course, minutes: 30 },
        steps: [{ id: "n", type: "add_note", body: "Left {{order.product_name}} ({{order.amount}}): {{order.checkout_link}}" }],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const asha = await order(course, "Asha Rao", "asha@example.com", 45); // abandoned 45 minutes ago
    await order(course, "Bala", "bala@example.com", 10); // only 10 minutes: too soon
    await order(course, "Chitra", "chitra@example.com", 60); // then paid on a later try
    await order(course, "Chitra", "CHITRA@example.com", 50, "paid");
    await order(course, "Dev", "dev@example.com", 90); // an older try …
    const devLatest = await order(course, "Dev", "dev@example.com", 40); // … and the latest
    await order(other, "Esha", "esha@example.com", 60); // another product
    await order(course, "Farah", "farah@example.com", 60 * 24 * 4); // too old (more than the wait + 2 days)

    expect(await runAbandonedCheckoutTriggers(run)).toBe(2);
    const runs = await t.admin.select({ ctx: workflowEnrollments.context, email: contacts.email, first: contacts.firstName, last: contacts.lastName, source: contacts.source })
      .from(workflowEnrollments).innerJoin(contacts, eq(contacts.id, workflowEnrollments.contactId)).where(eq(workflowEnrollments.workflowId, wf));
    expect(runs.map((r) => [r.email, (r.ctx as { orderId: string }).orderId]).sort()).toEqual([["asha@example.com", asha], ["dev@example.com", devLatest]]);
    expect(runs.find((r) => r.email === "asha@example.com")).toMatchObject({ first: "Asha", last: "Rao", source: "Checkout: Course" });

    // Not again for the same order, even once the run has ended.
    await runDueWorkflows(run);
    expect(await runAbandonedCheckoutTriggers(run)).toBe(0);

    const [note] = await t.admin.execute<{ body: string }>(sql`select n.body from contact_notes n join contacts c on c.id = n.contact_id where c.email = 'asha@example.com'`);
    expect(note!.body).toBe(`Left Course (₹1,999.00): https://app.example.com/pay/${course}`);
  });

  it("checks its settings, and only the runner can start it", async () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.parse({ ...base, trigger: { type: "checkout_abandoned", productId: null } }).trigger).toMatchObject({ minutes: 60 });
    expect(workflowInput.safeParse({ ...base, trigger: { type: "checkout_abandoned", productId: null, minutes: 5 } }).success).toBe(false);
    const [g] = await t.admin.execute<{ a: boolean; b: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.run_abandoned_checkout_triggers()', 'execute') as a, has_function_privilege('authenticated', 'app.workflow_order(uuid)', 'execute') as b, has_function_privilege('app_service', 'app.run_abandoned_checkout_triggers()', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, b: false, s: true });
  });
});
