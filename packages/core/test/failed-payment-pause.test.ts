import { domains, withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  connectPaymentAccount,
  createAgency,
  createCommunity,
  createCourse,
  createProduct,
  createSubAccount,
  getRetryTarget,
  handlePaymentWebhook,
  listPaymentFailures,
  listSubscriptions,
  parseWebhook,
  requestPaymentRetryEmail,
  retryToken,
  runPaymentFailureEmails,
  safePayUrl,
  startCheckout,
  verifyRetryToken,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// Arhaan's rule (docs/PAYMENTS.md "When a recurring payment fails"): a failed instalment or renewal pauses the access the
// product gave, the buyer gets a "Pay now" email, and the access comes back by itself once the payment goes through.

let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let membership: string;
let courseId: string;
let communityId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://crm.example.com";
const mails: { to?: unknown; subject?: unknown; text?: unknown; html?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<f${mails.length}@test>` }) });

let n = 0;
const rzp = (async (url: string) => {
  if (url.endsWith("/v1/plans")) return Response.json({ id: `plan_${++n}` });
  if (url.endsWith("razorpay.com/v1/subscriptions")) return Response.json({ id: `sub_f${++n}`, short_url: `https://rzp.io/i/sub_f${n}`, status: "created" });
  return Response.json({});
}) as unknown as typeof fetch;
const signRzp = (body: string) => new Headers({ "x-razorpay-signature": createHmac("sha256", "whsec_rzp").update(body).digest("hex") });
type Sub = { id: string; ourId: string };
const rzpEvent = (event: string, sub: Sub, extra: { payment?: { id: string; amount: number }; paidCount?: number } = {}) =>
  JSON.stringify({
    event,
    payload: {
      subscription: { entity: { id: sub.id, notes: { subscription_id: sub.ourId }, current_end: 1_800_000_000, paid_count: extra.paidCount ?? 1, short_url: `https://rzp.io/i/${sub.id}` } },
      ...(extra.payment ? { payment: { entity: extra.payment } } : {}),
    },
  });
const webhook = (body: string) => service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, signRzp(body), undefined, rzp));
const subscription = async (id: string) => (await as((tx) => listSubscriptions(tx, subAccountId, { includePending: true }))).find((s) => s.id === id)!;
const access = async (contactId: string) => {
  const [c] = await t.admin.execute<{ status: string; paused: string | null }>(
    sql`select status, paused_subscription_id as paused from course_enrollments where contact_id = ${contactId} and course_id = ${courseId}`,
  );
  const [m] = await t.admin.execute<{ status: string; paused: string | null }>(
    sql`select status, paused_subscription_id as paused from community_members where contact_id = ${contactId} and community_id = ${communityId}`,
  );
  return { course: c?.status, community: m?.status, courseMarker: c?.paused ?? null, communityMarker: m?.paused ?? null };
};
const notes = async (contactId: string) => (await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${contactId} order by created_at`)).map((r) => r.body);

let pays = 0;
async function activeSubscription(email: string) {
  const { orderId, url } = await service((tx) => startCheckout(tx, membership, { name: "Asha Rao", email, phone: "" }, "https://app.test", rzp));
  const sub = { id: url.split("/").pop()!, ourId: orderId };
  await webhook(rzpEvent("subscription.activated", sub));
  await webhook(rzpEvent("subscription.charged", sub, { payment: { id: `pay_f${++pays}`, amount: 99900 } }));
  const s = await subscription(sub.ourId);
  return { ...sub, contactId: s.contactId! };
}
const fail = (sub: Sub, paidCount = 1) => webhook(rzpEvent("subscription.pending", sub, { paidCount }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fitness Co" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hello@fitness.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  courseId = await as((tx) => createCourse(tx, scope(), "Strength club"));
  communityId = await as((tx) => createCommunity(tx, scope(), "Members"));
  membership = await as((tx) =>
    createProduct(
      tx,
      { agencyId, subAccountId },
      {
        description: null,
        tags: [],
        successMessage: null,
        redirectUrl: null,
        name: "Membership",
        price: 999,
        currency: "INR",
        provider: "razorpay",
        billing: "subscription",
        billingInterval: "month",
        billingIntervalCount: 1,
        courseId,
        communityId,
      },
    ),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("failed recurring payments", () => {
  it("pauses course and community access, emails a pay link once, and restores everything when the charge goes through", async () => {
    const sub = await activeSubscription("asha@buyer.test");
    expect(await access(sub.contactId)).toMatchObject({ course: "active", community: "active" });

    await fail(sub);
    await fail(sub); // Razorpay sends it again: recorded once
    const s = await subscription(sub.ourId);
    expect(s).toMatchObject({ status: "past_due", payUrl: `https://rzp.io/i/${sub.id}` });
    expect(s.accessPausedAt).toBeInstanceOf(Date);
    expect(await access(sub.contactId)).toEqual({ course: "revoked", community: "removed", courseMarker: sub.ourId, communityMarker: sub.ourId });
    const failures = await as((tx) => listPaymentFailures(tx, subAccountId, { contactId: sub.contactId }));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ subscriptionId: sub.ourId, productName: "Membership", amount: 99900, currency: "INR", resolvedAt: null, subscriptionStatus: "past_due" });
    expect(await notes(sub.contactId)).toContainEqual('Course and community access from "Membership" paused until the payment goes through');

    // The tick emails the buyer once, from the account's email, with a signed "Pay now" link to Razorpay's page.
    mails.length = 0;
    expect(await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } })).toEqual({ due: 1, sent: 1 });
    expect(await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } })).toEqual({ due: 0, sent: 0 });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "asha@buyer.test", subject: "Payment failed for Membership" });
    const link = String(mails[0]!.text).match(/https:\/\/crm\.example\.com\/pay\/retry\/(\S+)/)?.[1];
    expect(link).toBe(retryToken(sub.ourId));
    expect(String(mails[0]!.html)).toContain("Pay now");
    expect(await service((tx) => getRetryTarget(tx, link!))).toEqual({ kind: "redirect", url: `https://rzp.io/i/${sub.id}`, business: "Fitness Co" });
    expect(await service((tx) => getRetryTarget(tx, `${sub.ourId}.forged`))).toEqual({ kind: "not_found" });
    const saved = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${sub.contactId} and m.subject = 'Payment failed for Membership'`);
    expect(saved[0]!.n).toBe(1);

    // Resending: only with payments.manage; the tick sends it again.
    await expect(as((tx) => requestPaymentRetryEmail(tx, sub.ourId), stranger)).rejects.toThrow("No failed payment you can manage was found.");
    expect(await as((tx) => requestPaymentRetryEmail(tx, sub.ourId))).toBe(failures[0]!.id);
    expect(await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } })).toEqual({ due: 1, sent: 1 });

    // Paid: access back, failure resolved, a note, and the link now says it's all paid.
    await webhook(rzpEvent("subscription.charged", sub, { payment: { id: `pay_f${++pays}`, amount: 99900 }, paidCount: 2 }));
    const after = await subscription(sub.ourId);
    expect(after).toMatchObject({ status: "active", accessPausedAt: null });
    expect(await access(sub.contactId)).toEqual({ course: "active", community: "active", courseMarker: null, communityMarker: null });
    expect((await as((tx) => listPaymentFailures(tx, subAccountId, { contactId: sub.contactId })))[0]!.resolvedAt).toBeInstanceOf(Date);
    expect(await as((tx) => listPaymentFailures(tx, subAccountId, { contactId: sub.contactId, openOnly: true }))).toEqual([]);
    expect(await notes(sub.contactId)).toContainEqual('Payment for "Membership" received: course and community access restored');
    expect(await service((tx) => getRetryTarget(tx, link!))).toEqual({ kind: "up_to_date", business: "Fitness Co" });
    await expect(as((tx) => requestPaymentRetryEmail(tx, sub.ourId))).rejects.toThrow("That payment has already been made.");
    expect(await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } })).toEqual({ due: 0, sent: 0 });

    // A later failure (the next payment) is a new one.
    await fail(sub, 2);
    expect(await as((tx) => listPaymentFailures(tx, subAccountId, { contactId: sub.contactId }))).toHaveLength(2);
  });

  it("keeps access while another live subscription to the same product pays for it", async () => {
    const first = await activeSubscription("ravi@buyer.test");
    const second = await activeSubscription("ravi@buyer.test");
    expect(second.contactId).toBe(first.contactId);
    await fail(first);
    expect((await subscription(first.ourId)).status).toBe("past_due");
    expect(await access(first.contactId)).toMatchObject({ course: "active", community: "active", courseMarker: null });
  });

  it("leaves access removed when the subscription ends without the payment", async () => {
    const sub = await activeSubscription("meera@buyer.test");
    await fail(sub);
    await webhook(rzpEvent("subscription.halted", sub));
    expect(await subscription(sub.ourId)).toMatchObject({ status: "cancelled", accessPausedAt: null });
    expect(await access(sub.contactId)).toEqual({ course: "revoked", community: "removed", courseMarker: null, communityMarker: null });
    expect((await as((tx) => listPaymentFailures(tx, subAccountId, { contactId: sub.contactId })))[0]!.resolvedAt).toBeNull();
    // No email for an ended subscription.
    mails.length = 0;
    await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } });
    expect(mails.filter((m) => m.to === "meera@buyer.test")).toEqual([]);
  });

  it("doesn't pause access of a subscription the seller paused", async () => {
    const sub = await activeSubscription("kiran@buyer.test");
    await t.admin.execute(sql`update subscriptions set paused_at = now() where id = ${sub.ourId}`);
    await fail(sub);
    expect(await subscription(sub.ourId)).toMatchObject({ status: "past_due", accessPausedAt: null });
    expect(await access(sub.contactId)).toMatchObject({ course: "active", community: "active" });
  });

  it("reads failures from both providers' webhooks", () => {
    const sub = { id: "sub_X1", ourId: "11111111-2222-4333-8444-555555555555" };
    const body = rzpEvent("subscription.pending", sub, { paidCount: 3 });
    expect(parseWebhook("razorpay", "whsec_rzp", body, signRzp(body))).toMatchObject({
      kind: "subscription_status",
      status: "past_due",
      providerSubscriptionId: "sub_X1",
      ourId: sub.ourId,
      failure: { ref: "pending:sub_X1:3", amount: null, payUrl: "https://rzp.io/i/sub_X1" },
    });
    // Paused at Razorpay isn't a failure.
    const paused = rzpEvent("subscription.paused", sub);
    expect(parseWebhook("razorpay", "whsec_rzp", paused, signRzp(paused))).not.toHaveProperty("failure");

    const stripe = JSON.stringify({
      type: "invoice.payment_failed",
      data: {
        object: {
          object: "invoice",
          id: "in_123",
          subscription: "sub_S1",
          amount_due: 49900,
          hosted_invoice_url: "https://invoice.stripe.com/i/acct_1/test_abc",
          subscription_details: { metadata: { subscription_id: sub.ourId } },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", "whsec_s").update(`${ts}.${stripe}`).digest("hex");
    expect(parseWebhook("stripe", "whsec_s", stripe, new Headers({ "stripe-signature": `t=${ts},v1=${sig}` }))).toMatchObject({
      kind: "subscription_status",
      status: "past_due",
      providerSubscriptionId: "sub_S1",
      ourId: sub.ourId,
      failure: { ref: "in_123", amount: 49900, payUrl: "https://invoice.stripe.com/i/acct_1/test_abc" },
    });
  });

  it("signs the pay link and only redirects to the providers' own pages", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    expect(verifyRetryToken(retryToken(id))).toBe(id);
    expect(verifyRetryToken(`${id}.AAAAAAAAAAAAAAAAAAAAAA`)).toBeNull();
    expect(safePayUrl("https://rzp.io/i/abc")).toBe("https://rzp.io/i/abc");
    expect(safePayUrl("https://invoice.stripe.com/i/x")).toBe("https://invoice.stripe.com/i/x");
    expect(safePayUrl("https://pages.razorpay.com/x")).toBe("https://pages.razorpay.com/x");
    expect(safePayUrl("https://evil.com/?rzp.io")).toBeNull();
    expect(safePayUrl("https://rzp.io.evil.com/x")).toBeNull();
    expect(safePayUrl("http://rzp.io/i/abc")).toBeNull();
    expect(safePayUrl(null)).toBeNull();
  });
});

// docs/FUNNELS.md "Links in messages on the client's domain".
describe("on the client's own domain", () => {
  const domain = (status: string) => t.admin.update(domains).set({ status }).where(eq(domains.hostname, "www.own-site.test"));
  beforeAll(async () => {
    await t.admin.insert(domains).values({ agencyId, subAccountId, hostname: "www.own-site.test", status: "active" });
  });
  afterAll(async () => {
    await t.admin.delete(domains).where(eq(domains.hostname, "www.own-site.test"));
  });

  it.each([["active", "https://www.own-site.test"], ["pending", ORIGIN]])("the pay link with the domain %s", async (status, origin) => {
    await domain(status);
    const sub = await activeSubscription(`${status}@buyer.test`);
    await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } }); // the ones waiting from the tests above
    await fail(sub);
    expect(await runPaymentFailureEmails(service, { origin: ORIGIN, deps: { transport } })).toEqual({ due: 1, sent: 1 });
    const mail = mails.at(-1)!;
    expect(`${mail.text} ${mail.html}`).toContain(`${origin}/pay/retry/${retryToken(sub.ourId)}`);
    if (status === "active") expect(`${mail.text} ${mail.html}`).not.toContain(ORIGIN);
  });
});
