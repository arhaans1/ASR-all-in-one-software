import { agencyMembers, auditLog, contacts, coupons, formSubmissions, forms, orders, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  calendarChoices,
  communityChoices,
  contactPickList,
  courseChoices,
  createAgency,
  createCalendar,
  createCommunity,
  createContact,
  createCoupon,
  createCourse,
  createForm,
  createOpportunity,
  createPipeline,
  createProduct,
  createSubAccount,
  createWebinar,
  formChoices,
  listCalendars,
  listCommunities,
  listAuditLog,
  listAuditPeople,
  listContacts,
  listCoupons,
  listCourses,
  listForms,
  listPipelineSummaries,
  listProducts,
  listStages,
  listWebinars,
  newestContact,
  pipelineChoices,
  productChoices,
  webinarChoices,
} from "../src";

// The speed work on the heavy pages (Opportunities, Funnels, Automations, Payments, ...) replaced some list
// queries. For every kind of person (agency owner and admin, client admin, a client user without Payments or
// Pages, someone from another agency) these tests check the new queries return exactly what the old ones did:
// - listProducts / listCoupons / listForms now compute their totals in one pass (a lateral join) instead of two
//   correlated subqueries; the old versions are copied below as legacy*.
// - the automation builder's pickers (productChoices, formChoices, ...) return the same rows, in the same order,
//   as the full lists, with only the id and name.
// - the Opportunities contact picker (contactPickList) returns the same contacts as listContacts did, and the
//   Custom values preview contact (newestContact) is listContacts' first row.
// - listAuditLog orders by created_at desc nulls last (to use the index) and returns what desc order did. The same
//   descNullsLast order is used for the other NOT NULL columns with such indexes; listContacts' pages are checked here.
// - app.has_module (migration 0279) asks app.can() first; it answers what the old order did.

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "clientAdmin" | "clientUser" | "outsider", string>;
let agencyId = "";
let subAccountId = "";
let otherSub = "";
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (sub = subAccountId) => ({ agencyId, subAccountId: sub, userId: u.owner });
const people = () => Object.entries(u) as [keyof typeof u, string][];

// As listProducts, listCoupons and listForms were before (two correlated subqueries per row).
const legacyProducts = (tx: UserTx, sub: string) =>
  tx
    .select({
      id: products.id,
      name: products.name,
      planGroup: products.planGroup,
      status: products.status,
      sales: sql<number>`(select count(*)::int from ${orders} o where o.product_id = products.id and o.status = 'paid')`,
      revenue: sql<number>`(select coalesce(sum(o.amount - o.refunded_amount), 0)::int from ${orders} o where o.product_id = products.id and o.status = 'paid')`,
    })
    .from(products)
    .where(eq(products.subAccountId, sub))
    .orderBy(desc(products.createdAt));
const legacyCoupons = (tx: UserTx, sub: string) =>
  tx
    .select({
      id: coupons.id,
      code: coupons.code,
      redemptions: sql<number>`(select count(*)::int from ${orders} o where o.coupon_id = coupons.id and o.status = 'paid')`,
      discounted: sql<number>`(select coalesce(sum(o.discount), 0)::int from ${orders} o where o.coupon_id = coupons.id and o.status = 'paid')`,
    })
    .from(coupons)
    .where(eq(coupons.subAccountId, sub))
    .orderBy(desc(coupons.createdAt));
const legacyForms = (tx: UserTx, sub: string) =>
  tx
    .select({
      id: forms.id,
      name: forms.name,
      submissions: sql<number>`(select count(*)::int from ${formSubmissions} s where s.form_id = forms.id)`,
      lastSubmissionAt: sql<Date | null>`(select max(s.created_at) from ${formSubmissions} s where s.form_id = forms.id)`,
    })
    .from(forms)
    .where(eq(forms.subAccountId, sub))
    .orderBy(desc(forms.updatedAt));

const productInput = (name: string, price: number) => ({ name, description: null, price, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null });

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Speed Co", slug: "speed-co" }));
  subAccountId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Bakery" }));
  otherSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Arcade" }));
  await as(u.outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: u.clientAdmin, role: "admin" },
    { subAccountId, agencyId, userId: u.clientUser, role: "user", modules: ["contacts", "opportunities"] },
  ]);

  for (const sub of [subAccountId, otherSub]) {
    // Contacts: most added by the owner, two by the client user (who may only see their own).
    const contactIds: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const by = i <= 2 && sub === subAccountId ? u.clientUser : u.owner;
      const c = await as(by, (tx) => createContact(tx, { ...scope(sub), userId: by }, { firstName: i % 3 ? `Person ${i}` : undefined, email: `p${i}-${sub.slice(0, 4)}@example.com` }));
      contactIds.push(c.id);
    }
    // Products with paid, pending and partly refunded orders, coupons with and without redemptions.
    const productIds: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const p = await as(u.owner, (tx) => createProduct(tx, scope(sub), productInput(`Product ${i}`, 1000 * i)));
      productIds.push(typeof p === "string" ? p : (p as { id: string }).id);
    }
    const couponIds: string[] = [];
    for (const code of ["launch20", "vip", "unused"]) {
      await as(u.owner, (tx) => createCoupon(tx, scope(sub), { code, kind: "percent", value: 20 }));
      couponIds.push((await t.admin.select({ id: coupons.id }).from(coupons).where(sql`${coupons.subAccountId} = ${sub} and lower(${coupons.code}) = ${code}`))[0]!.id);
    }
    let n = 0;
    for (const [pi, productId] of productIds.slice(0, 3).entries())
      for (let k = 0; k <= pi + 1; k++) {
        n++;
        const status = k % 3 === 2 ? "pending" : "paid";
        await t.admin.insert(orders).values({
          id: randomUUID(),
          agencyId,
          subAccountId: sub,
          productId,
          productName: "Product",
          contactId: contactIds[n % contactIds.length]!,
          amount: 50000 + 1000 * n,
          refundedAmount: n % 4 === 0 && status === "paid" ? 10000 : 0,
          discount: k === 0 ? 0 : 500 * k,
          couponId: k === 0 ? null : couponIds[k % 2]!,
          currency: "INR",
          provider: "razorpay",
          providerRef: `order_${sub.slice(0, 6)}_${n}`,
          status,
          paidAt: status === "paid" ? new Date() : null,
        });
      }
    // Forms with and without submissions.
    const formIds: string[] = [];
    for (const name of ["Enquiry", "Waitlist", "Empty"]) formIds.push(await as(u.owner, (tx) => createForm(tx, scope(sub), name)));
    for (const [fi, formId] of formIds.slice(0, 2).entries())
      for (let k = 0; k <= fi * 2; k++)
        await t.admin.insert(formSubmissions).values({ agencyId, subAccountId: sub, formId, contactId: contactIds[k]!, answers: [], createdAt: new Date(Date.now() - (k + fi) * 3_600_000) });
    // Pickers: calendars, courses with lessons, communities, webinars, pipelines with stages and deals.
    for (const name of ["Strategy call", "Audit"]) await as(u.owner, (tx) => createCalendar(tx, scope(sub), name));
    for (const title of ["Yoga", "Sleep"]) {
      const courseId = await as(u.owner, (tx) => createCourse(tx, scope(sub), title));
      await as(u.owner, (tx) => addModule(tx, scope(sub), courseId, "Week 1"));
    }
    await as(u.owner, (tx) => createCommunity(tx, scope(sub), "Circle"));
    await as(u.owner, (tx) => createWebinar(tx, scope(sub), "Masterclass"));
    await as(u.owner, (tx) => createPipeline(tx, scope(sub), { name: "Sales", stages: ["New", "Won"] }));
    await as(u.owner, (tx) => createPipeline(tx, scope(sub), { name: "Support", stages: ["Open", "Waiting", "Closed"] }));
    const [sales] = await as(u.owner, (tx) => listPipelineSummaries(tx, sub));
    const [first] = await as(u.owner, (tx) => listStages(tx, sub, sales!.id));
    await as(u.owner, (tx) => createOpportunity(tx, scope(sub), { contactId: contactIds[3]!, pipelineId: sales!.id, stageId: first!.id, title: "Deal" }));
  }
  // A lesson so lesson counts aren't all zero.
  const [course] = await as(u.owner, (tx) => listCourses(tx, subAccountId));
  const moduleId = (await t.admin.execute<{ id: string }>(sql`select id from course_modules where course_id = ${course!.id} limit 1`))[0]!.id;
  await as(u.owner, (tx) => addLesson(tx, scope(), course!.id, moduleId, "Breathing"));
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("single-pass totals give the same results", () => {
  it("has data to compare", async () => {
    const rows = await as(u.owner, (tx) => listProducts(tx, subAccountId));
    expect(rows.some((r) => r.sales > 0 && r.revenue > 0)).toBe(true);
    expect((await as(u.owner, (tx) => listCoupons(tx, subAccountId))).some((c) => c.redemptions > 0)).toBe(true);
    expect((await as(u.owner, (tx) => listForms(tx, subAccountId))).some((f) => f.submissions > 1)).toBe(true);
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("products, coupons and forms for %s", async (who) => {
    for (const sub of [subAccountId, otherSub]) {
      const [newProducts, oldProducts, newCoupons, oldCoupons, newForms, oldForms] = await as(u[who], async (tx) => [
        await listProducts(tx, sub),
        await legacyProducts(tx, sub),
        await listCoupons(tx, sub),
        await legacyCoupons(tx, sub),
        await listForms(tx, sub),
        await legacyForms(tx, sub),
      ]);
      expect(newProducts.map(({ id, name, planGroup, status, sales, revenue }) => ({ id, name, planGroup, status, sales, revenue }))).toEqual(oldProducts);
      expect(newCoupons.map(({ id, code, redemptions, discounted }) => ({ id, code, redemptions, discounted }))).toEqual(oldCoupons);
      expect(newForms.map(({ id, name, submissions, lastSubmissionAt }) => ({ id, name, submissions, lastSubmissionAt }))).toEqual(oldForms);
    }
  });
});

describe("pickers match the full lists", () => {
  it("has data to compare", async () => {
    expect((await as(u.owner, (tx) => pipelineChoices(tx, subAccountId))).map((p) => p.stages.length)).toEqual([5, 2, 3]); // the default pipeline, then Sales and Support
    expect((await as(u.owner, (tx) => productChoices(tx, subAccountId))).length).toBe(4);
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("for %s", async (who) => {
    for (const sub of [subAccountId, otherSub]) {
      await as(u[who], async (tx) => {
        const ids = <T extends { id: string; name?: string; title?: string }>(rows: T[]) => rows.map((r) => ({ id: r.id, name: r.name ?? r.title }));
        expect(ids(await productChoices(tx, sub))).toEqual(ids(await listProducts(tx, sub)));
        expect(ids(await formChoices(tx, sub))).toEqual(ids(await listForms(tx, sub)));
        expect(ids(await calendarChoices(tx, sub))).toEqual(ids(await listCalendars(tx, sub)));
        expect(ids(await courseChoices(tx, sub))).toEqual(ids(await listCourses(tx, sub)));
        expect(ids(await communityChoices(tx, sub))).toEqual(ids(await listCommunities(tx, sub)));
        expect(ids(await webinarChoices(tx, sub))).toEqual(ids(await listWebinars(tx, sub)));
        const old = await Promise.all(
          (await listPipelineSummaries(tx, sub)).map(async (p) => ({ id: p.id, name: p.name, stages: (await listStages(tx, sub, p.id)).map((s) => ({ id: s.id, name: s.name })) })),
        );
        expect((await pipelineChoices(tx, sub)).map(({ id, name, stages }) => ({ id, name, stages }))).toEqual(old);
      });
    }
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("contact picker for %s", async (who) => {
    for (const sub of [subAccountId, otherSub]) {
      const [picked, listed] = await as(u[who], async (tx) => [await contactPickList(tx, sub, 500), (await listContacts(tx, sub, { limit: 500 })).rows]);
      expect(picked).toEqual(listed.map(({ id, firstName, lastName, email, phone }) => ({ id, firstName, lastName, email, phone })));
    }
    if (who === "clientUser") expect((await as(u[who], (tx) => contactPickList(tx, subAccountId))).length).toBeGreaterThan(0);
  });
});

describe("custom values preview and activity log", () => {
  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("newest contact for %s", async (who) => {
    for (const sub of [subAccountId, otherSub]) {
      const [newest, listed] = await as(u[who], async (tx) => [await newestContact(tx, sub), (await listContacts(tx, sub, { limit: 1 })).rows[0] ?? null]);
      expect(newest).toEqual(listed);
    }
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("activity log order for %s", async (who) => {
    const old = (tx: UserTx, sub: string | undefined, limit: number, before?: Date) =>
      tx
        .select({ id: auditLog.id, at: auditLog.createdAt })
        .from(auditLog)
        .where(and(eq(auditLog.agencyId, agencyId), sub ? eq(auditLog.subAccountId, sub) : undefined, before ? lt(auditLog.createdAt, before) : undefined))
        .orderBy(desc(auditLog.createdAt))
        .limit(limit);
    await as(u[who], async (tx) => {
      for (const sub of [undefined, subAccountId, otherSub]) {
        const all = await old(tx, sub, 200);
        const now = await listAuditLog(tx, { agencyId, subAccountId: sub }, { limit: 200 });
        // Rows written in one transaction share a time, so compare the times in order and the rows as a set
        // (leaving out the oldest time when the limit cut its rows).
        expect(now.map((r) => r.at)).toEqual(all.map((r) => r.at));
        const cut = all.length === 200 ? all.at(-1)!.at.getTime() : -1;
        const ids = (rows: { id: string; at: Date }[]) => rows.filter((r) => r.at.getTime() !== cut).map((r) => r.id).sort();
        expect(ids(now)).toEqual(ids(all));
        const before = all[Math.floor(all.length / 2)]?.at;
        expect((await listAuditLog(tx, { agencyId, subAccountId: sub }, { limit: 5, before })).map((r) => r.at)).toEqual((await old(tx, sub, 5, before)).map((r) => r.at));
      }
      if (who === "owner") expect((await listAuditLog(tx, { agencyId }, { limit: 200 })).length).toBeGreaterThan(20);
    });
  });
});

describe("activity filter people", () => {
  it("lists the same people as the old one-row-per-person join, for everyone", async () => {
    // "Log in as" rows (the real person behind them is listed too), and a row with no actor.
    await t.admin.insert(auditLog).values([
      { agencyId, subAccountId, actorUserId: u.clientUser, impersonatorUserId: u.staff, action: "update", entityType: "contacts" },
      { agencyId, subAccountId: otherSub, actorUserId: null, action: "insert", entityType: "contacts" },
    ]);
    const old = (tx: UserTx) =>
      tx.execute<{ id: string; name: string }>(sql`
        select distinct p.id, coalesce(p.full_name, p.email) as name
        from audit_log a join profiles p on p.id in (a.actor_user_id, a.impersonator_user_id)
        where a.agency_id = ${agencyId}::uuid order by 2 limit 200`);
    const byName = (rows: { id: string; name: string }[]) => [...rows].map((r) => ({ id: r.id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    let seen = 0;
    for (const who of ["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const) {
      const [before, after] = await as(u[who], async (tx) => [[...(await old(tx))], [...(await listAuditPeople(tx, agencyId))]]);
      expect(after.map((r) => ({ id: r.id, name: r.name })), who).toEqual(byName(before));
      seen += after.length;
    }
    expect(seen).toBeGreaterThan(2);
  });
});

describe("index-friendly order and has_module", () => {
  it("descNullsLast refuses a nullable column", async () => {
    const { descNullsLast } = await import("../src/sql-order");
    expect(() => descNullsLast(contacts.createdAt)).not.toThrow();
    expect(() => descNullsLast(contacts.email)).toThrow(/NOT NULL/);
  });

  it("the columns sorted with descNullsLast are NOT NULL in the database", async () => {
    const used = [
      ["agency_invoices", "issued_at"], ["ai_jobs", "created_at"], ["audit_log", "created_at"], ["billing_documents", "created_at"],
      ["broadcasts", "created_at"], ["community_posts", "created_at"], ["community_posts", "pinned"], ["contact_notes", "created_at"],
      ["contacts", "created_at"], ["conversations", "last_message_at"], ["credit_notes", "issued_at"], ["email_templates", "updated_at"],
      ["form_submissions", "created_at"], ["invoices", "issued_at"], ["media_assets", "created_at"], ["meta_event_log", "created_at"],
      ["orders", "created_at"], ["pages", "updated_at"], ["review_requests", "created_at"], ["studio_items", "updated_at"],
      ["subscriptions", "created_at"], ["team_notes", "updated_at"], ["team_notifications", "created_at"], ["workflow_events", "created_at"],
    ];
    const rows = await t.admin.execute<{ t: string; c: string; nullable: string }>(sql`
      select table_name as t, column_name as c, is_nullable as nullable from information_schema.columns
      where table_schema = 'public' and (table_name, column_name) in (${sql.join(used.map(([a, b]) => sql`(${a}, ${b})`), sql`, `)})`);
    expect(rows.length).toBe(used.length);
    expect(rows.filter((r) => r.nullable !== "NO")).toEqual([]);
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("contact pages in the old order for %s", async (who) => {
    for (const sub of [subAccountId, otherSub]) {
      await as(u[who], async (tx) => {
        for (const [limit, offset] of [[3, 0], [3, 3], [50, 0]] as const) {
          const now = (await listContacts(tx, sub, { limit, offset })).rows.map((r) => r.id);
          // created_at ties get a fixed tiebreak in both, so the pages are comparable.
          const old = (await tx.select({ id: contacts.id, at: contacts.createdAt }).from(contacts).where(eq(contacts.subAccountId, sub)).orderBy(desc(contacts.createdAt), asc(contacts.id))).map((r) => r);
          const sortedNow = (await listContacts(tx, sub, { limit: 500 })).rows.map((r) => ({ id: r.id, at: r.createdAt }));
          expect(sortedNow.map((r) => r.at)).toEqual(old.map((r) => r.at));
          expect(new Set(sortedNow.map((r) => r.id))).toEqual(new Set(old.map((r) => r.id)));
          expect(now.length).toBe(Math.max(0, Math.min(limit, old.length - offset)));
        }
      });
    }
  });

  it.each(["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const)("has_module answers as before for %s", async (who) => {
    const { MODULES } = await import("../src/modules");
    // As the database owner with the person's claims: people can't call the inner helpers directly.
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: u[who], role: "authenticated" })}, true)`);
      for (const sub of [subAccountId, otherSub]) {
        for (const m of MODULES) {
          const [r] = await tx.execute<{ now: boolean; old: boolean }>(sql`
            select app.has_module(${sub}::uuid, ${m.key}) as now,
              ((app.platform_sub_access(${sub}::uuid) and app.key_features_enabled(${sub}::uuid, ${m.key} || '.view', ${m.key})) or app.can(${sub}::uuid, ${m.key} || '.view')) as old`);
          expect({ module: m.key, now: r!.now }).toEqual({ module: m.key, now: r!.old });
        }
      }
      if (who === "clientUser") {
        const [seen] = await tx.execute<{ c: boolean; p: boolean }>(sql`select app.has_module(${subAccountId}::uuid, 'contacts') as c, app.has_module(${subAccountId}::uuid, 'payments') as p`);
        expect(seen).toEqual({ c: true, p: false });
      }
      if (who === "owner") expect((await tx.execute<{ n: number }>(sql`select count(*)::int as n from unnest(${sql.raw(`array[${MODULES.map((m) => `'${m.key}'`).join(",")}]`)}) k where app.has_module(${subAccountId}::uuid, k)`))[0]!.n).toBeGreaterThan(5);
    });
  });
});
