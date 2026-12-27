import { agencies, agencyMembers, clientOnboardings, contacts, customFieldDefinitions, customValues, forms, funnels, funnelSteps, memberships, orders, pages, pipelines, platformAdmins, roles, snapshots, subAccountMembers, subAccounts, upgradeRequests, withService, withUser, workflows, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  archiveSubAccount,
  captureSnapshot,
  connectPaymentAccount,
  deleteSnapshot,
  createAgency,
  createProduct,
  createSubAccount,
  featureStates,
  getSubAccountAccess,
  issueCheckoutInvite,
  listOnboardings,
  listSnapshots,
  listUpgradeRequests,
  loadSnapshot,
  myLoginPhone,
  onboardClient,
  requestUpgrade,
  resolveOnboarding,
  resolveUpgradeRequest,
  saveClientPlan,
  setPlanFeature,
  setPlanSnapshot,
  setSubAccountFeature,
  startCheckout,
  updateProduct,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const u: Record<"owner" | "staff" | "member" | "platform", string> = {} as never;
let agencyId: string;
let internalSub: string;
let templateSub: string;
let planId: string;
let snapshotId: string;
const ids: Record<"form" | "page" | "workflow" | "funnel" | "pipeline", string> = {} as never;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const product = { description: null, price: 2999, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };

/** A fake Razorpay: each checkout gets its own payment link. */
let link = 0;
const rzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/payment_links") && init?.method === "POST") return Response.json({ id: `plink_${++link}`, short_url: "https://rzp.io/i/x" });
  return Response.json({});
}) as unknown as typeof fetch;

/** A buyer checks out a product in the agency's own account and the payment is confirmed (as the webhook would). */
async function buy(productId: string, customer: { name: string; email: string; phone?: string }) {
  const { orderId } = await server((tx) => startCheckout(tx, productId, { phone: "", ...customer }, "https://app.test", rzp));
  const [o] = await t.admin.select().from(orders).where(eq(orders.id, orderId));
  await server((tx) => tx.execute(sql`select app.mark_order_paid(${o!.subAccountId}, 'razorpay', ${o!.providerRef}, 'pay_1')`));
  return orderId;
}
const onboardingFor = async (orderId: string) => (await t.admin.select().from(clientOnboardings).where(eq(clientOnboardings.sourceRef, orderId)))[0];

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "member", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  internalSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR (own account)" }));
  await t.admin.update(subAccounts).set({ kind: "internal" }).where(eq(subAccounts.id, internalSub));
  templateSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Template clinic" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: templateSub, userId: u.member, role: "admin" });

  // The template account's assets, referring to each other.
  const tenant = { agencyId, subAccountId: templateSub };
  ids.pipeline = (await t.admin.select().from(pipelines).where(eq(pipelines.subAccountId, templateSub)))[0]!.id;
  await t.admin.insert(customFieldDefinitions).values({ ...tenant, key: "clinic_size", label: "Clinic size" });
  await t.admin.insert(customValues).values({ ...tenant, key: "join_link", name: "Join link", value: "https://meet.example/abc" });
  ids.form = (await t.admin.insert(forms).values({ ...tenant, name: "Book a call", fields: [{ key: "email", type: "email" }] }).returning())[0]!.id;
  ids.page = (await t.admin.insert(pages).values({ ...tenant, title: "Webinar", slug: "webinar", content: { blocks: [{ type: "form", formId: ids.form }] }, publishedContent: { blocks: [] }, publishedAt: new Date() }).returning())[0]!.id;
  ids.workflow = (await t.admin.insert(workflows).values({ ...tenant, name: "Follow up", status: "active", trigger: { type: "form_submitted", formId: ids.form }, steps: [{ type: "create_deal", pipelineId: ids.pipeline }] }).returning())[0]!.id;
  ids.funnel = (await t.admin.insert(funnels).values({ ...tenant, name: "Free webinar", type: "free_webinar", status: "published", assets: { workflowIds: [ids.workflow], formIds: [ids.form] } as never, publishedAt: new Date() }).returning())[0]!.id;
  await t.admin.insert(funnelSteps).values({ ...tenant, funnelId: ids.funnel, position: 0, key: "register", name: "Register", kind: "page", pageId: ids.page });
  await t.admin.insert(contacts).values({ ...tenant, firstName: "Real lead", email: "lead@example.com" });

  planId = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Starter", price: 2999, interval: "month" }));
  await as(u.owner, (tx) => setPlanFeature(tx, planId, "meta_ads", "locked"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("snapshots", () => {
  it("agency staff capture selected assets from a client account; dependencies come along; client admins can't", async () => {
    expect(await errorOf(as(u.member, (tx) => captureSnapshot(tx, agencyId, { name: "Mine", sourceSubAccountId: templateSub, categories: ["forms"] })))).toMatch(/permission/);
    snapshotId = await as(u.staff, (tx) => captureSnapshot(tx, agencyId, { name: "Clinic starter", sourceSubAccountId: templateSub, categories: ["funnels"] }));
    const [s] = await as(u.owner, (tx) => listSnapshots(tx, agencyId));
    expect(s).toMatchObject({ name: "Clinic starter", source_name: "Template clinic" });
    expect(s!.counts).toEqual({ custom_field_definitions: 1, custom_values: 1, pipelines: 1, pipeline_stages: 5, forms: 1, pages: 1, workflows: 1, funnels: 1, funnel_steps: 1 });
    // Contacts and other people's data are never captured.
    const [raw] = await t.admin.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(JSON.stringify(raw!.contents)).not.toContain("lead@example.com");
    // Client members can't see the agency's snapshots.
    expect(await as(u.member, (tx) => listSnapshots(tx, agencyId))).toEqual([]);
  });
});

describe("loading a template into an existing account", () => {
  it("adds drafts next to what's there: taken page addresses and funnel names get a number, the account's own values stay", async () => {
    const existing = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Existing clinic" }));
    const tenant = { agencyId, subAccountId: existing };
    await t.admin.insert(pages).values({ ...tenant, title: "My webinar", slug: "webinar", content: { blocks: [] } });
    await t.admin.insert(funnels).values({ ...tenant, name: "Free webinar", type: "free_webinar" });
    await t.admin.insert(customValues).values({ ...tenant, key: "join_link", name: "Join link", value: "https://mine.example" });
    await t.admin.insert(contacts).values({ ...tenant, firstName: "Their lead" });

    // Only people who manage templates, only into this agency's accounts.
    expect(await errorOf(as(u.member, (tx) => loadSnapshot(tx, snapshotId, templateSub)))).toMatch(/permission/);
    const other = await as(u.platform, (tx) => createAgency(tx, { name: "Other", slug: "other-load" }));
    const otherSub = await as(u.platform, (tx) => createSubAccount(tx, { agencyId: other, name: "Not yours" }));
    expect(await errorOf(as(u.staff, (tx) => loadSnapshot(tx, snapshotId, otherSub)))).toMatch(/client accounts/);

    expect(await as(u.staff, (tx) => loadSnapshot(tx, snapshotId, existing))).toMatchObject({ funnels: 1, pages: 1 });
    const slugs = (await t.admin.select().from(pages).where(eq(pages.subAccountId, existing))).map((p) => p.slug).sort();
    expect(slugs).toEqual(["webinar", "webinar-2"]);
    const names = (await t.admin.select().from(funnels).where(eq(funnels.subAccountId, existing))).map((f) => f.name).sort();
    expect(names).toEqual(["Free webinar", "Free webinar (2)"]);
    const [copy] = await t.admin.select().from(funnels).where(and(eq(funnels.subAccountId, existing), eq(funnels.name, "Free webinar (2)")));
    expect(copy!.status).toBe("draft");
    const [page] = await t.admin.select().from(pages).where(and(eq(pages.subAccountId, existing), eq(pages.slug, "webinar-2")));
    const [step] = await t.admin.select().from(funnelSteps).where(eq(funnelSteps.funnelId, copy!.id));
    expect(step!.pageId).toBe(page!.id);
    expect(page!.publishedAt).toBeNull();
    expect((await t.admin.select().from(customValues).where(eq(customValues.subAccountId, existing))).map((v) => v.value)).toEqual(["https://mine.example"]);
    expect(await t.admin.select().from(contacts).where(eq(contacts.subAccountId, existing))).toHaveLength(1);

    // Loading again adds another copy (webinar-3, Free webinar (3)).
    await as(u.owner, (tx) => loadSnapshot(tx, snapshotId, existing));
    expect((await t.admin.select().from(pages).where(eq(pages.subAccountId, existing))).map((p) => p.slug).sort()).toEqual(["webinar", "webinar-2", "webinar-3"]);

    // An automation with an inbound webhook gets its own key in each copy (the key is unique everywhere).
    const [hook] = await t.admin
      .insert(workflows)
      .values({ agencyId, subAccountId: templateSub, name: "From Zapier", trigger: { type: "inbound_webhook" }, steps: [], inboundKey: "templatekey_templatekey_1", inboundSample: { email: "x@example.com" } })
      .returning();
    const hooks = await as(u.owner, (tx) => captureSnapshot(tx, agencyId, { name: "Webhook starter", sourceSubAccountId: templateSub, categories: ["workflows"] }));
    await as(u.owner, (tx) => loadSnapshot(tx, hooks, existing));
    await as(u.owner, (tx) => loadSnapshot(tx, hooks, existing));
    const copies = await t.admin.select().from(workflows).where(and(eq(workflows.subAccountId, existing), eq(workflows.name, "From Zapier")));
    expect(copies).toHaveLength(2);
    expect(new Set(copies.map((c) => c.inboundKey)).size).toBe(2);
    for (const c of copies) {
      expect(c.inboundKey).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
      expect(c.inboundKey).not.toBe("templatekey_templatekey_1");
      expect(c.inboundSample).toBeNull();
    }
    await t.admin.delete(workflows).where(eq(workflows.id, hook!.id));
    await as(u.owner, (tx) => deleteSnapshot(tx, hooks));
  });
});

describe("manual onboarding", () => {
  it("needs the owner's email and phone together, or neither", async () => {
    const make = (o: { ownerEmail?: string; ownerPhone?: string }) => as(u.staff, (tx) => onboardClient(tx, agencyId, { name: "Half Owner", ...o }));
    await expect(make({ ownerEmail: "half@example.com", ownerPhone: "" })).rejects.toThrow(/owner's phone number too/);
    await expect(make({ ownerEmail: "", ownerPhone: "98450 12345" })).rejects.toThrow(/owner's email too/);
    await expect(make({ ownerEmail: "half@example.com", ownerPhone: "123" })).rejects.toThrow(/10-digit/);
    expect(await t.admin.select().from(subAccounts).where(eq(subAccounts.name, "Half Owner"))).toEqual([]);
  });

  it("creates a client account on a plan from a snapshot (drafts, fresh ids) and invites the owner as Account owner", async () => {
    await as(u.owner, (tx) => setPlanSnapshot(tx, planId, snapshotId));
    const r = await as(u.staff, (tx) => onboardClient(tx, agencyId, { name: "Dr. Mehta Clinic", planId, ownerEmail: "Mehta@Example.com", ownerPhone: "98450 12345", ownerName: "Dr Mehta" }));
    expect(r).toMatchObject({ status: "created" });
    expect(r.token).toBeTruthy();
    const sub = r.subAccountId!;
    const [row] = await t.admin.select().from(subAccounts).where(eq(subAccounts.id, sub));
    expect(row).toMatchObject({ kind: "client", planId, name: "Dr. Mehta Clinic" });
    // The plan's features apply.
    expect((await as(u.owner, (tx) => featureStates(tx, sub))).meta_ads).toBe("locked");

    // Assets copied as drafts, with references pointing at the copies.
    const [page] = await t.admin.select().from(pages).where(eq(pages.subAccountId, sub));
    const [form] = await t.admin.select().from(forms).where(eq(forms.subAccountId, sub));
    const [wf] = await t.admin.select().from(workflows).where(eq(workflows.subAccountId, sub));
    const [fn] = await t.admin.select().from(funnels).where(eq(funnels.subAccountId, sub));
    const [step] = await t.admin.select().from(funnelSteps).where(eq(funnelSteps.subAccountId, sub));
    const [pipe] = await t.admin.select().from(pipelines).where(eq(pipelines.subAccountId, sub));
    expect(page!.publishedAt).toBeNull();
    expect(page!.publishedContent).toBeNull();
    expect(wf!.status).toBe("draft");
    expect(fn!.status).toBe("draft");
    expect(form!.id).not.toBe(ids.form);
    expect(page!.content).toEqual({ blocks: [{ type: "form", formId: form!.id }] });
    expect(wf!.trigger).toEqual({ type: "form_submitted", formId: form!.id });
    expect(wf!.steps).toEqual([{ type: "create_deal", pipelineId: pipe!.id }]);
    expect(fn!.assets).toEqual({ workflowIds: [wf!.id], formIds: [form!.id] });
    expect(step!.pageId).toBe(page!.id);
    expect(await t.admin.select().from(pipelines).where(eq(pipelines.subAccountId, sub))).toHaveLength(1); // no extra starter pipeline
    expect(await t.admin.select().from(contacts).where(eq(contacts.subAccountId, sub))).toEqual([]);
    expect((await t.admin.select().from(customValues).where(eq(customValues.subAccountId, sub)))[0]).toMatchObject({ key: "join_link", value: "https://meet.example/abc" });
    // The template is untouched.
    expect((await t.admin.select().from(workflows).where(eq(workflows.id, ids.workflow)))[0]!.status).toBe("active");

    // The owner signs up with that email and accepts: Account owner, able to sign in to the account.
    const mehta = await t.createUser("mehta@example.com");
    await as(mehta, (tx) => tx.execute(sql`select app.accept_invitation(${r.token})`));
    const [m] = await t.admin.select({ key: roles.key }).from(memberships).innerJoin(roles, eq(roles.id, memberships.roleId)).where(and(eq(memberships.userId, mehta), eq(memberships.subAccountId, sub)));
    expect(m!.key).toBe("sub_owner");
    const access = await as(mehta, (tx) => getSubAccountAccess(tx, mehta, sub));
    expect(access).not.toBeNull();
    expect(access!.permissions).toContain("settings.billing");
    expect(access!.modules).toContain("funnels");
    expect(access!.modules).not.toContain("meta_ads");
  });

  it("without a snapshot: a starter pipeline; internal accounts; plan limits; only people who may create accounts", async () => {
    const r = await as(u.owner, (tx) => onboardClient(tx, agencyId, { name: "Ops workspace", kind: "internal" }));
    expect(r).toMatchObject({ status: "created", token: null, invitationId: null });
    expect((await t.admin.select().from(subAccounts).where(eq(subAccounts.id, r.subAccountId!)))[0]!.kind).toBe("internal");
    expect(await t.admin.select().from(pipelines).where(eq(pipelines.subAccountId, r.subAccountId!))).toHaveLength(1);
    expect(await errorOf(as(u.member, (tx) => onboardClient(tx, agencyId, { name: "Sneaky" })))).toMatch(/permission/);
    await t.admin.update(agencies).set({ plan: "pro" }).where(eq(agencies.id, agencyId));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    expect(await errorOf(as(u.owner, (tx) => onboardClient(tx, agencyId, { name: "One too many" })))).toMatch(/allows 1 client account\./i);
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  });

  it("self-managed accounts (docs/ONBOARDING-REVAMP.md §6): the type is set on creation and doesn't leak to the next account", async () => {
    const [self, next] = await as(u.owner, async (tx) => [await onboardClient(tx, agencyId, { name: "Solo Shop", management: "self" }), await onboardClient(tx, agencyId, { name: "Managed Shop" })]);
    const kind = async (id: string) => (await t.admin.select({ m: subAccounts.management }).from(subAccounts).where(eq(subAccounts.id, id)))[0]!.m;
    expect(await kind(self!.subAccountId!)).toBe("self");
    expect(await kind(next!.subAccountId!)).toBe("managed");
    expect((await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, self!.subAccountId!)))!.subAccount.management).toBe("self");
  });
});

describe("onboarding after checkout", () => {
  let saasProduct: string;
  let normalProduct: string;

  it("only the agency's own account can sell a client plan, set by people who manage plans", async () => {
    const scope = { agencyId, subAccountId: internalSub, userId: u.owner };
    await as(u.owner, (tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
    saasProduct = await as(u.owner, (tx) => createProduct(tx, { agencyId, subAccountId: internalSub }, { ...product, name: "Starter plan", saasPlanId: planId }));
    normalProduct = await as(u.owner, (tx) => createProduct(tx, { agencyId, subAccountId: internalSub }, { ...product, name: "Consultation" }));
    // A client account can't sell the agency's plans (that would create accounts in the agency).
    expect(await errorOf(as(u.member, (tx) => createProduct(tx, { agencyId, subAccountId: templateSub }, { ...product, name: "Resell", saasPlanId: planId })))).toMatch(/only the agency's own account/i);
    // Editing without the field leaves the plan alone.
    await as(u.owner, (tx) => updateProduct(tx, internalSub, saasProduct, { ...product, name: "Starter plan (monthly)" }));
  });

  it("a test-mode payment never creates an account", async () => {
    const orderId = await buy(saasProduct, { name: "Test Buyer", email: "test-buyer@example.com" });
    expect(await onboardingFor(orderId)).toBeUndefined();
  });

  it("a live paid order creates the account once, invites the owner once, and normal products are unchanged", async () => {
    await t.admin.execute(sql`update payment_accounts set test_mode = 0 where sub_account_id = ${internalSub}`);
    const orderId = await buy(saasProduct, { name: "Priya Shah", email: "Priya@Example.com", phone: "98450 33333" });
    const onb = await onboardingFor(orderId);
    expect(onb).toMatchObject({ status: "created", source: "checkout", ownerEmail: "priya@example.com", planId });
    const [sub] = await t.admin.select().from(subAccounts).where(eq(subAccounts.id, onb!.subAccountId!));
    expect(sub).toMatchObject({ name: "Priya Shah", kind: "client", planId });
    // The plan's snapshot was loaded.
    expect(await t.admin.select().from(funnels).where(eq(funnels.subAccountId, sub!.id))).toHaveLength(1);

    // The payment confirmation arriving again (webhook retry, return page) changes nothing.
    const [o] = await t.admin.select().from(orders).where(eq(orders.id, orderId));
    await server((tx) => tx.execute(sql`select app.mark_order_paid(${internalSub}, 'razorpay', ${o!.providerRef}, 'pay_1')`));
    expect(await t.admin.select().from(subAccounts).where(eq(subAccounts.name, "Priya Shah"))).toHaveLength(1);

    // The server issues the invitation once.
    const invite = await server((tx) => issueCheckoutInvite(tx, orderId));
    expect(invite).toMatchObject({ email: "priya@example.com", accountName: "Priya Shah", agencyName: "ASR", appOrigin: null });
    expect(await server((tx) => issueCheckoutInvite(tx, orderId))).toBeNull();
    const priya = await t.createUser("priya@example.com");
    await as(priya, (tx) => tx.execute(sql`select app.accept_invitation(${invite!.token})`));
    // The phone typed at the checkout signs them in from now on.
    expect((await as(priya, (tx) => myLoginPhone(tx)))?.phone).toBe("+919845033333");
    expect(await as(priya, (tx) => getSubAccountAccess(tx, priya, sub!.id))).not.toBeNull();

    // A normal product: no account, the buyer is a contact as before.
    const plain = await buy(normalProduct, { name: "Arjun", email: "arjun@example.com" });
    expect(await onboardingFor(plain)).toBeUndefined();
    expect((await t.admin.select().from(orders).where(eq(orders.id, plain)))[0]!.status).toBe("paid");
    expect(await t.admin.select().from(contacts).where(and(eq(contacts.subAccountId, internalSub), eq(contacts.email, "arjun@example.com")))).toHaveLength(1);
  });

  it("a checkout phone that's no number, or someone else's, is left off the invitation, which is still sent", async () => {
    for (const [email, phone] of [["leela@example.com", "+919845033333"], ["omar@example.com", "0000000"], ["nina@example.com", ""]] as const) {
      const orderId = await buy(saasProduct, { name: email.split("@")[0]!, email, phone });
      expect(await server((tx) => issueCheckoutInvite(tx, orderId))).toMatchObject({ email });
      const [inv] = await t.admin.execute<{ phone: string | null }>(sql`select phone from invitations where email = ${email}`);
      expect(inv).toEqual({ phone: null });
    }
  });

  it("the invitation links to the agency's own app domain once it's live", async () => {
    const setDomain = (status: string) =>
      t.admin.execute(sql`update agencies set branding = branding || jsonb_build_object('appDomain', 'app.myagency.test', 'appDomainStatus', ${status}::text) where id = ${agencyId}`);
    await setDomain("pending");
    const pending = await buy(saasProduct, { name: "Kiran Rao", email: "kiran@example.com" });
    expect(await server((tx) => issueCheckoutInvite(tx, pending))).toMatchObject({ email: "kiran@example.com", appOrigin: null });
    await setDomain("active");
    const live = await buy(saasProduct, { name: "Meera Iyer", email: "meera@example.com" });
    expect(await server((tx) => issueCheckoutInvite(tx, live))).toMatchObject({ email: "meera@example.com", appOrigin: "https://app.myagency.test" });
    await t.admin.execute(sql`update agencies set branding = branding - 'appDomain' - 'appDomainStatus' where id = ${agencyId}`);
  });

  it("an unpaid order does nothing; a buyer already in the agency is flagged, not duplicated; a full plan is flagged and the payment still counts", async () => {
    const { orderId: unpaid } = await server((tx) => startCheckout(tx, saasProduct, { name: "Later", email: "later@example.com", phone: "" }, "https://app.test", rzp));
    await t.admin.update(orders).set({ status: "failed" }).where(eq(orders.id, unpaid));
    expect(await onboardingFor(unpaid)).toBeUndefined();

    const before = (await t.admin.select().from(subAccounts)).length;
    const again = await buy(saasProduct, { name: "Priya Shah", email: "priya@example.com" });
    expect(await onboardingFor(again)).toMatchObject({ status: "duplicate", subAccountId: null });
    const staffBuy = await buy(saasProduct, { name: "Staff", email: "staff@example.com" });
    expect(await onboardingFor(staffBuy)).toMatchObject({ status: "duplicate" });
    expect((await t.admin.select().from(subAccounts)).length).toBe(before);

    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    const full = await buy(saasProduct, { name: "Neha", email: "neha@example.com" });
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
    expect(await onboardingFor(full)).toMatchObject({ status: "failed" });
    expect((await t.admin.select().from(orders).where(eq(orders.id, full)))[0]!.status).toBe("paid");

    // The agency dashboard shows them until dismissed; client members don't see them.
    const { attention, recent } = await as(u.owner, (tx) => listOnboardings(tx, agencyId));
    expect(attention.map((a) => a.status).sort()).toEqual(["duplicate", "duplicate", "failed"]);
    expect(recent.map((r) => r.owner_email)).toContain("priya@example.com");
    expect((await as(u.member, (tx) => listOnboardings(tx, agencyId))).attention).toEqual([]);
    await as(u.owner, (tx) => resolveOnboarding(tx, attention[0]!.id));
    expect((await as(u.owner, (tx) => listOnboardings(tx, agencyId))).attention).toHaveLength(2);
    expect(await errorOf(as(u.member, (tx) => resolveOnboarding(tx, attention[1]!.id)))).toMatch(/permission/);
  });
});

describe("request upgrade", () => {
  it("a client asks for a locked feature once; the agency sees it and resolves it", async () => {
    await as(u.owner, (tx) => setSubAccountFeature(tx, templateSub, "meta_ads", "locked"));
    expect(await errorOf(as(u.member, (tx) => requestUpgrade(tx, templateSub, "contacts")))).toMatch(/isn't locked/);
    const id = await as(u.member, (tx) => requestUpgrade(tx, templateSub, "meta_ads"));
    expect(await as(u.member, (tx) => requestUpgrade(tx, templateSub, "meta_ads"))).toBe(id);
    const list = await as(u.owner, (tx) => listUpgradeRequests(tx, agencyId));
    expect(list).toMatchObject([{ id, sub_account_name: "Template clinic", feature_label: "Meta Ads" }]);
    expect(await as(u.member, (tx) => tx.select().from(upgradeRequests))).toHaveLength(1); // their own
    expect(await errorOf(as(u.member, (tx) => resolveUpgradeRequest(tx, id)))).toMatch(/permission/);
    await as(u.owner, (tx) => resolveUpgradeRequest(tx, id));
    expect(await as(u.owner, (tx) => listUpgradeRequests(tx, agencyId))).toEqual([]);
    expect(await errorOf(as(u.member, (tx) => tx.insert(upgradeRequests).values({ agencyId, subAccountId: templateSub, featureKey: "meta_ads" })))).toMatch(/permission denied/i);
    // A request from a client account in the trash doesn't stay on the agency dashboard.
    await as(u.member, (tx) => requestUpgrade(tx, templateSub, "meta_ads"));
    expect(await as(u.owner, (tx) => listUpgradeRequests(tx, agencyId))).toHaveLength(1);
    await t.admin.update(subAccounts).set({ deletedAt: new Date() }).where(eq(subAccounts.id, templateSub));
    expect(await as(u.owner, (tx) => listUpgradeRequests(tx, agencyId))).toEqual([]);
    await t.admin.update(subAccounts).set({ deletedAt: null }).where(eq(subAccounts.id, templateSub));
    await t.admin.update(upgradeRequests).set({ resolvedAt: new Date() }).where(eq(upgradeRequests.subAccountId, templateSub));
  });
});

describe("agency account limits", () => {
  it("the database's limit matches the plan table in plans.ts", async () => {
    const { PLANS } = await import("../src/plans");
    for (const [key, plan] of Object.entries(PLANS)) {
      await t.admin.update(agencies).set({ plan: key }).where(eq(agencies.id, agencyId));
      const [r] = await t.admin.execute<{ n: number | null }>(sql`select app.agency_sub_account_limit(${agencyId}::uuid) as n`);
      expect(r!.n).toBe(plan.subAccounts);
    }
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  });

  it("archived client accounts don't count: on Free, archiving the only account frees its place", async () => {
    const own = await as(u.owner, (tx) => createAgency(tx, { name: "Solo", slug: "solo-limit" }));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, own));
    const first = await as(u.owner, (tx) => onboardClient(tx, own, { name: "First Clinic" }));
    expect(first.status).toBe("created");
    expect(await errorOf(as(u.owner, (tx) => onboardClient(tx, own, { name: "Second Clinic" })))).toMatch(/allows 1 client account\./i);
    await as(u.owner, (tx) => archiveSubAccount(tx, first.subAccountId!, "First Clinic"));
    expect(await as(u.owner, (tx) => onboardClient(tx, own, { name: "Second Clinic" }))).toMatchObject({ status: "created" });
  });
});

describe("deleting a snapshot", () => {
  it("is a soft delete: hidden, unloaded from plans, unusable, and its name is free again", async () => {
    const id = await as(u.owner, (tx) => captureSnapshot(tx, agencyId, { name: "Throwaway", sourceSubAccountId: templateSub, categories: ["forms"] }));
    const plan = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Temp plan", price: 0, interval: "month" }));
    await as(u.owner, (tx) => setPlanSnapshot(tx, plan, id));
    expect(await errorOf(as(u.member, (tx) => deleteSnapshot(tx, id)))).toMatch(/permission/);
    await as(u.staff, (tx) => deleteSnapshot(tx, id));
    expect((await as(u.owner, (tx) => listSnapshots(tx, agencyId))).map((s) => s.id)).not.toContain(id);
    const [row] = await t.admin.select().from(snapshots).where(eq(snapshots.id, id));
    expect(row!.deletedAt).not.toBeNull();
    expect((await as(u.owner, (tx) => tx.execute<{ snapshot_id: string | null }>(sql`select snapshot_id from plans where id = ${plan}::uuid`)))[0]!.snapshot_id).toBeNull();
    expect(await errorOf(as(u.owner, (tx) => onboardClient(tx, agencyId, { name: "From deleted", snapshotId: id })))).toMatch(/pick one of your templates/i);
    expect(await errorOf(as(u.owner, (tx) => setPlanSnapshot(tx, plan, id)))).toMatch(/pick one of your templates/i);
    await as(u.owner, (tx) => captureSnapshot(tx, agencyId, { name: "Throwaway", sourceSubAccountId: templateSub, categories: ["forms"] }));
  });
});
