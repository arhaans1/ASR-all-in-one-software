import { orders, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getProduct,
  paidDownloads,
  setOrderBump,
  setProductDownload,
  startCheckout,
  updateProduct,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let guide: string; // ₹499 guide with a PDF
let planner: string; // ₹199 order bump with its own file
let call: string; // ₹2,999 call, no file
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Asha Pillai", email: "asha@buyer.test", phone: "+919822223333" };
const ORIGIN = "https://crm.example.com";
const GUIDE_URL = "https://files.example.test/meal-guide.pdf";
const PLANNER_URL = "https://drive.example.test/planner";

let links = 0;
const paid = new Set<string>();
const rzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/payment_links") && init?.method === "POST") {
    const id = `plink_${++links}`;
    return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
  }
  const id = url.match(/payment_links\/(plink_\d+)/)?.[1];
  if (id) return Response.json({ id, status: paid.has(id) ? "paid" : "created", payments: paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
  return Response.json({ items: [] });
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Kitchen" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  const scope = { agencyId, subAccountId };
  guide = await as((tx) => createProduct(tx, scope, { ...base, name: "Meal guide", price: 499, downloadUrl: GUIDE_URL, downloadName: "the meal guide (PDF)" }));
  planner = await as((tx) => createProduct(tx, scope, { ...base, name: "Weekly planner", price: 199 }));
  call = await as((tx) => createProduct(tx, scope, { ...base, name: "Coaching call", price: 2999 }));
  await as((tx) => setProductDownload(tx, subAccountId, planner, { downloadUrl: ` ${PLANNER_URL} `, downloadName: "" }));
  await as((tx) => setOrderBump(tx, subAccountId, guide, { bumpProductId: planner }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("digital downloads", () => {
  it("saves an https link and a name; anything else is refused", async () => {
    expect(await as((tx) => getProduct(tx, subAccountId, guide))).toMatchObject({ downloadUrl: GUIDE_URL, downloadName: "the meal guide (PDF)" });
    expect(await as((tx) => getProduct(tx, subAccountId, planner))).toMatchObject({ downloadUrl: PLANNER_URL, downloadName: null });
    await expect(as((tx) => setProductDownload(tx, subAccountId, call, { downloadUrl: "http://plain.example.test/x" }))).rejects.toThrow(/https/);
    await expect(as((tx) => setProductDownload(tx, subAccountId, call, { downloadUrl: "javascript:alert(1)" }))).rejects.toThrow(/https/);
    // Editing the product without the field keeps it.
    const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
    await as((tx) => updateProduct(tx, subAccountId, guide, { ...base, name: "Meal guide", price: 549 }));
    expect((await as((tx) => getProduct(tx, subAccountId, guide)))!.downloadUrl).toBe(GUIDE_URL);
  });

  it("gives the files only once the order is paid, with its order bump's", async () => {
    const { orderId } = await server((tx) => startCheckout(tx, guide, { ...buyer, bump: true }, ORIGIN, rzp));
    expect(await server((tx) => paidDownloads(tx, { orderId }))).toEqual([]);
    paid.add(`plink_${links}`);
    expect(await server((tx) => confirmOrder(tx, orderId, rzp))).toMatchObject({ status: "paid" });
    expect(await server((tx) => paidDownloads(tx, { orderId }))).toEqual([
      { name: "the meal guide (PDF)", url: GUIDE_URL },
      { name: "Weekly planner", url: PLANNER_URL },
    ]);
    // A refunded order gives nothing.
    await t.admin.update(orders).set({ status: "refunded" }).where(eq(orders.id, orderId));
    expect(await server((tx) => paidDownloads(tx, { orderId }))).toEqual([]);
    await t.admin.update(orders).set({ status: "paid" }).where(eq(orders.id, orderId));
  });

  it("fills {{order.download_link}} from the contact's latest paid purchase with a file, preferring the trigger's product", async () => {
    const [o] = await t.admin.select().from(orders).where(eq(orders.productId, guide));
    const run = async (trigger: Record<string, unknown>) => {
      const [w] = await t.admin.execute<{ id: string }>(sql`insert into workflows (agency_id, sub_account_id, name, trigger) values (${agencyId}, ${subAccountId}, 'Deliver', ${JSON.stringify(trigger)}::jsonb) returning id`);
      const [e] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${w!.id}, ${o!.contactId}) returning id`);
      const [r] = await t.admin.execute<{ d: { name: string; url: string } | null }>(sql`select app.workflow_download(${e!.id}) as d`);
      return r!.d;
    };
    expect(await run({ type: "order_paid", productId: planner })).toEqual({ name: "Weekly planner", url: PLANNER_URL });
    expect(await run({ type: "order_paid", productIds: [guide] })).toEqual({ name: "the meal guide (PDF)", url: GUIDE_URL });
    expect(await run({ type: "tag_added" })).not.toBeNull();
    // Without a paid purchase there's no file.
    await t.admin.update(orders).set({ status: "refunded" }).where(eq(orders.id, o!.id));
    expect(await run({ type: "order_paid", productId: guide })).toBeNull();
  });
});
