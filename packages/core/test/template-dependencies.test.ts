import { agencyMembers, brandKits, calendars, pages, products, snapshotCopies, snapshots, subAccountMembers, withUser, workflows, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { captureSnapshot, createAgency, createSubAccount, listSnapshots, loadSnapshot, pushSnapshot, refreshSnapshot } from "../src";

// Templates bring the calendars and products their pages and automations use, and the brand kit
// (docs/HIERARCHY.md "Templates"): copies point at the new account's own calendars and products.

let t: TestDb;
let owner: string;
let staff: string;
let sourceOnly: string;
let agencyId: string;
let source: string;
let snapshotId: string;
const src = {} as Record<"consult" | "notes" | "vip" | "unusedProduct" | "discovery" | "strategy" | "unusedCalendar" | "page" | "workflow", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const copyOf = async (sub: string, kind: string, sourceId: string) =>
  (await t.admin.select().from(snapshotCopies).where(and(eq(snapshotCopies.subAccountId, sub), eq(snapshotCopies.kind, kind), eq(snapshotCopies.sourceId, sourceId))))[0]?.copyId;
const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const newAccount = (name: string) => as(owner, (tx) => createSubAccount(tx, { agencyId, name }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  sourceOnly = await t.createUser("source-only@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-deps" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  source = await newAccount("Template clinic");
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: source, userId: sourceOnly, role: "admin" });
  const tenant = { agencyId, subAccountId: source };

  await t.admin.insert(brandKits).values({
    ...tenant,
    colors: ["#112233", "#445566"],
    font: "serif",
    tagline: "Healthy smiles",
    voice: "Warm and simple",
    businessName: "Template Clinic Pvt Ltd",
    privacyUrl: "https://template.example/privacy",
  });
  const product = (name: string, amount: number) => ({ ...tenant, name, amount, currency: "INR", provider: "razorpay" });
  src.notes = (await t.admin.insert(products).values(product("Notes", 9900)).returning())[0]!.id;
  src.vip = (await t.admin.insert(products).values(product("VIP day", 990000)).returning())[0]!.id;
  src.unusedProduct = (await t.admin.insert(products).values(product("Not used", 5000)).returning())[0]!.id;
  src.consult = (
    await t.admin
      .insert(products)
      .values({ ...product("Consult", 50000), bumpProductId: src.notes, bumpHeadline: "Add notes", upsellProductId: src.vip, razorpayPlanId: "plan_template", razorpayPlanKey: "k" })
      .returning()
  )[0]!.id;
  // A paid booking calendar hosted by an agency member, and one hosted by someone only in the template account.
  src.discovery = (await t.admin.insert(calendars).values({ ...tenant, name: "Discovery call", productId: src.consult, ownerUserId: staff, durationMinutes: 45 }).returning())[0]!.id;
  src.strategy = (await t.admin.insert(calendars).values({ ...tenant, name: "Strategy session", ownerUserId: sourceOnly }).returning())[0]!.id;
  src.unusedCalendar = (await t.admin.insert(calendars).values({ ...tenant, name: "Not used" }).returning())[0]!.id;

  src.page = (
    await t.admin
      .insert(pages)
      .values({ ...tenant, title: "Book", slug: "book", content: { blocks: [{ type: "calendar", calendarId: src.discovery }, { type: "checkout", productId: src.consult }] } })
      .returning()
  )[0]!.id;
  src.workflow = (
    await t.admin
      .insert(workflows)
      .values({ ...tenant, name: "After booking", status: "draft", trigger: { type: "appointment_booked", calendarId: src.strategy }, steps: [{ type: "wait", minutes: 5 }] })
      .returning()
  )[0]!.id;

  snapshotId = await as(owner, (tx) => captureSnapshot(tx, agencyId, { name: "Clinic with bookings", sourceSubAccountId: source, categories: ["pages", "workflows"] }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("templates bring the calendars and products their items use", () => {
  it("captures only the calendars and products that are used (and what those use), and the brand kit's look", async () => {
    const [snap] = await as(owner, (tx) => listSnapshots(tx, agencyId));
    expect(snap!.counts).toMatchObject({ calendars: 2, products: 3, brand_kits: 1, pages: 1, workflows: 1 });
    const contents = (await one(t.admin.select().from(snapshots).where(eq(snapshots.id, snapshotId)))).contents;
    expect(contents.calendars!.map((c) => c.name).sort()).toEqual(["Discovery call", "Strategy session"]);
    expect(contents.products!.map((p) => p.name).sort()).toEqual(["Consult", "Notes", "VIP day"]);
    expect(contents.brand_kits![0]).toMatchObject({ colors: ["#112233", "#445566"], business_name: null, privacy_url: null });
  });

  it("a new account gets its own copies, and the page and automation point at them", async () => {
    const acc = await newAccount("Clinic A");
    await as(owner, (tx) => loadSnapshot(tx, snapshotId, acc));

    const cals = await t.admin.select().from(calendars).where(eq(calendars.subAccountId, acc));
    expect(cals.map((c) => c.name).sort()).toEqual(["Discovery call", "Strategy session"]);
    const prods = await t.admin.select().from(products).where(eq(products.subAccountId, acc));
    expect(prods.map((p) => p.name).sort()).toEqual(["Consult", "Notes", "VIP day"]);

    const discovery = cals.find((c) => c.name === "Discovery call")!;
    const strategy = cals.find((c) => c.name === "Strategy session")!;
    const consult = prods.find((p) => p.name === "Consult")!;
    expect(discovery.id).not.toBe(src.discovery);
    expect(await copyOf(acc, "calendars", src.discovery)).toBe(discovery.id);
    // The paid booking uses the copied product; the agency member stays host; someone only in the template account doesn't.
    expect(discovery).toMatchObject({ productId: consult.id, ownerUserId: staff, durationMinutes: 45 });
    expect(strategy.ownerUserId).toBeNull();
    // Bumps and upsells point at the copies; the template account's Razorpay plan doesn't come along.
    expect(consult).toMatchObject({
      bumpProductId: prods.find((p) => p.name === "Notes")!.id,
      upsellProductId: prods.find((p) => p.name === "VIP day")!.id,
      bumpHeadline: "Add notes",
      razorpayPlanId: null,
      razorpayPlanKey: null,
    });

    const page = await one(t.admin.select().from(pages).where(eq(pages.subAccountId, acc)));
    expect(page.content).toEqual({ blocks: [{ type: "calendar", calendarId: discovery.id }, { type: "checkout", productId: consult.id }] });
    const wf = await one(t.admin.select().from(workflows).where(eq(workflows.subAccountId, acc)));
    expect(wf.trigger).toEqual({ type: "appointment_booked", calendarId: strategy.id });

    const kit = await one(t.admin.select().from(brandKits).where(eq(brandKits.subAccountId, acc)));
    expect(kit).toMatchObject({ agencyId, colors: ["#112233", "#445566"], font: "serif", tagline: "Healthy smiles", voice: "Warm and simple", businessName: null, privacyUrl: null });
  });

  it("an account that already has a same-named calendar, product and its own brand kit keeps and uses its own", async () => {
    const acc = await newAccount("Clinic B");
    const tenant = { agencyId, subAccountId: acc };
    const ownCal = (await t.admin.insert(calendars).values({ ...tenant, name: "discovery CALL", durationMinutes: 20 }).returning())[0]!.id;
    const ownConsult = (await t.admin.insert(products).values({ ...tenant, name: "Consult", amount: 50000, currency: "INR", provider: "razorpay" }).returning())[0]!.id;
    // Same name but another price: a different product, so the template's is copied.
    await t.admin.insert(products).values({ ...tenant, name: "Notes", amount: 100, currency: "INR", provider: "razorpay" });
    await t.admin.insert(brandKits).values({ ...tenant, colors: ["#abcdef"] });

    await as(owner, (tx) => loadSnapshot(tx, snapshotId, acc));

    const cals = await t.admin.select().from(calendars).where(eq(calendars.subAccountId, acc));
    expect(cals.map((c) => c.name).sort()).toEqual(["Strategy session", "discovery CALL"]);
    expect((await one(t.admin.select().from(calendars).where(eq(calendars.id, ownCal)))).durationMinutes).toBe(20);
    const prods = await t.admin.select().from(products).where(eq(products.subAccountId, acc));
    expect(prods.map((p) => `${p.name} ${p.amount}`).sort()).toEqual(["Consult 50000", "Notes 100", "Notes 9900", "VIP day 990000"]);
    const page = await one(t.admin.select().from(pages).where(eq(pages.subAccountId, acc)));
    expect(page.content).toEqual({ blocks: [{ type: "calendar", calendarId: ownCal }, { type: "checkout", productId: ownConsult }] });
    // The account's own product isn't changed (no bump or upsell added to it).
    expect(await one(t.admin.select().from(products).where(eq(products.id, ownConsult)))).toMatchObject({ bumpProductId: null, upsellProductId: null });
    expect((await one(t.admin.select().from(brandKits).where(eq(brandKits.subAccountId, acc)))).colors).toEqual(["#abcdef"]);
  });

  it("pushes never change a calendar or product already in the account", async () => {
    const acc = await newAccount("Clinic C");
    await as(owner, (tx) => loadSnapshot(tx, snapshotId, acc));
    await t.admin.update(calendars).set({ durationMinutes: 90 }).where(eq(calendars.id, src.discovery));
    await t.admin.update(products).set({ amount: 60000 }).where(eq(products.id, src.consult));
    await as(staff, (tx) => refreshSnapshot(tx, snapshotId));
    const [r] = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [acc] }));
    expect(r).toMatchObject({ added: 0 });
    const cal = await one(t.admin.select().from(calendars).where(eq(calendars.id, (await copyOf(acc, "calendars", src.discovery))!)));
    expect(cal.durationMinutes).toBe(45);
    const consult = await one(t.admin.select().from(products).where(eq(products.id, (await copyOf(acc, "products", src.consult))!)));
    expect(consult.amount).toBe(50000);
    await t.admin.update(calendars).set({ durationMinutes: 45 }).where(eq(calendars.id, src.discovery));
    await t.admin.update(products).set({ amount: 50000 }).where(eq(products.id, src.consult));
  });

  it("an account loaded from a template saved before this gets the calendars and products on the next push", async () => {
    // A template as saved before: no calendars, products or brand kit; its copies point at the template account's.
    const old = await as(owner, (tx) => captureSnapshot(tx, agencyId, { name: "Saved earlier", sourceSubAccountId: source, categories: ["pages"] }));
    const stripped = (await one(t.admin.select().from(snapshots).where(eq(snapshots.id, old)))).contents;
    delete stripped.calendars;
    delete stripped.products;
    delete stripped.brand_kits;
    await t.admin.update(snapshots).set({ contents: stripped }).where(eq(snapshots.id, old));
    const acc = await newAccount("Clinic D");
    await as(owner, (tx) => loadSnapshot(tx, old, acc));
    const page = await one(t.admin.select().from(pages).where(eq(pages.subAccountId, acc)));
    expect(page.content).toEqual({ blocks: [{ type: "calendar", calendarId: src.discovery }, { type: "checkout", productId: src.consult }] });

    await as(staff, (tx) => refreshSnapshot(tx, old));
    const [r] = await as(staff, (tx) => pushSnapshot(tx, old, { subAccountIds: [acc] }));
    expect(r).toMatchObject({ updated: 1 });
    const cal = (await copyOf(acc, "calendars", src.discovery))!;
    const consult = (await copyOf(acc, "products", src.consult))!;
    expect(cal).toBeTruthy();
    expect((await one(t.admin.select().from(pages).where(eq(pages.id, page.id)))).content).toEqual({ blocks: [{ type: "calendar", calendarId: cal }, { type: "checkout", productId: consult }] });
    expect(await t.admin.select().from(brandKits).where(eq(brandKits.subAccountId, acc))).toHaveLength(1);
  });
});
