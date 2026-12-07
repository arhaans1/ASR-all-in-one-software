import { broadcasts, emailTemplates, forms, subAccountMembers, workflows, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createPage,
  duplicatePage,
  emptyPage,
  publishPage,
  createProduct,
  duplicateProduct,
  addLesson,
  addModule,
  createCourse,
  duplicateCourse,
  enrollByEmail,
  getCourse,
  setBundleCourses,
  updateCourse,
  updateLesson,
  updateModule,
  copyName,
  createAgency,
  createBroadcast,
  createForm,
  createSubAccount,
  createWorkflow,
  duplicateBroadcast,
  duplicateEmailTemplate,
  duplicateForm,
  duplicateWorkflow,
  emailDesignSchema,
  getForm,
  getWorkflow,
  saveBroadcast,
  saveEmailTemplate,
  saveWorkflow,
  setWorkflowStatus,
} from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const design = emailDesignSchema.parse({ blocks: [{ id: "h", type: "heading", text: "Hello", size: "large", align: "center" }] });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  // A team member with Contacts only: no automations, forms or broadcasts.
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: viewer, role: "user", modules: ["contacts"] }]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("copy names", () => {
  it("adds (copy), then numbers it, and doesn't stack suffixes", () => {
    expect(copyName("Welcome", [])).toBe("Welcome (copy)");
    expect(copyName("Welcome", ["Welcome", "welcome (COPY)"])).toBe("Welcome (copy 2)");
    expect(copyName("Welcome (copy)", ["Welcome", "Welcome (copy)"])).toBe("Welcome (copy 2)");
    expect(copyName("Welcome (copy 2)", ["Welcome (copy)", "Welcome (copy 2)", "Welcome (copy 3)"])).toBe("Welcome (copy 4)");
    const long = "x".repeat(130);
    expect(copyName(long, []).length).toBe(120);
    expect(copyName(long, [])).toMatch(/x \(copy\)$/);
  });
});

describe("duplicate", () => {
  it("copies an automation as a draft, with its own webhook URL", async () => {
    const id = await as(owner, (tx) => createWorkflow(tx, scope(), "Lead nurture"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, id, {
        name: "Lead nurture",
        trigger: { type: "inbound_webhook" },
        steps: [{ id: "s1", type: "add_tag", tag: "lead" }],
        exitOn: [{ type: "replied" }],
      } as never),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
    const copy = await as(owner, (tx) => duplicateWorkflow(tx, scope(), id));
    const [a, b] = await Promise.all([as(owner, (tx) => getWorkflow(tx, subAccountId, id)), as(owner, (tx) => getWorkflow(tx, subAccountId, copy))]);
    expect(b).toMatchObject({ name: "Lead nurture (copy)", status: "draft", trigger: a!.trigger, steps: a!.steps, exitOn: a!.exitOn });
    const keys = await t.admin.select({ id: workflows.id, key: workflows.inboundKey }).from(workflows).where(eq(workflows.subAccountId, subAccountId));
    const key = (x: string) => keys.find((k) => k.id === x)!.key;
    expect(key(copy)).toBeTruthy();
    expect(key(copy)).not.toBe(key(id));
    // Again: numbered.
    const again = await as(owner, (tx) => duplicateWorkflow(tx, scope(), id));
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, again)))!.name).toBe("Lead nurture (copy 2)");
  });

  it("copies a form's questions and settings", async () => {
    const id = await as(owner, (tx) => createForm(tx, scope(), "Free guide"));
    await t.admin.update(forms).set({ settings: { ...(await t.admin.select().from(forms).where(eq(forms.id, id)))[0]!.settings, redirectUrl: "https://smile.example.com/thanks" } }).where(eq(forms.id, id));
    const copy = await as(owner, (tx) => duplicateForm(tx, scope(), id));
    const [a, b] = await Promise.all([as(owner, (tx) => getForm(tx, subAccountId, id)), as(owner, (tx) => getForm(tx, subAccountId, copy))]);
    expect(b!.name).toBe("Free guide (copy)");
    expect(b!.status).toBe("active");
    expect(b!.fields.map((f) => [f.kind, f.label])).toEqual(a!.fields.map((f) => [f.kind, f.label]));
    expect(b!.settings.redirectUrl).toBe("https://smile.example.com/thanks");
    // An older form whose fields no longer match today's shape is copied as stored, not emptied.
    const old = await as(owner, (tx) => createForm(tx, scope(), "Old form"));
    await t.admin.update(forms).set({ fields: [{ id: "q1", kind: "email", label: "Email" }] }).where(eq(forms.id, old));
    const oldCopy = await as(owner, (tx) => duplicateForm(tx, scope(), old));
    const [raw] = await t.admin.select({ fields: forms.fields }).from(forms).where(eq(forms.id, oldCopy));
    expect(raw!.fields).toEqual([expect.objectContaining({ id: "q1", kind: "email", label: "Email" })]);
  });

  it("copies a broadcast as a draft, even a sent one, without its results", async () => {
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Diwali offer"));
    const audience = { tags: ["Newsletter"], excludeTags: ["staff"] };
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Diwali offer", subject: "20% off", body: "Hi", design, audience }));
    await t.admin.update(broadcasts).set({ status: "sent", recipients: 40, sentCount: 40 }).where(eq(broadcasts.id, id));
    const copy = await as(owner, (tx) => duplicateBroadcast(tx, scope(), id));
    const [b] = await t.admin.select().from(broadcasts).where(eq(broadcasts.id, copy));
    expect(b).toMatchObject({ name: "Diwali offer (copy)", status: "draft", subject: "20% off", recipients: 0, sentCount: 0, channel: "email", createdBy: owner });
    expect(b!.audience).toMatchObject(audience);
    expect(b!.design).toMatchObject({ blocks: [expect.objectContaining({ text: "Hello" })] });
  });

  it("copies an email template under a free name", async () => {
    const id = await as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: "Newsletter", subject: "News", design }));
    const copy = await as(owner, (tx) => duplicateEmailTemplate(tx, scope(), id));
    const again = await as(owner, (tx) => duplicateEmailTemplate(tx, scope(), copy));
    const rows = await t.admin.select({ id: emailTemplates.id, name: emailTemplates.name, subject: emailTemplates.subject }).from(emailTemplates).where(eq(emailTemplates.subAccountId, subAccountId));
    expect(rows.find((r) => r.id === copy)).toMatchObject({ name: "Newsletter (copy)", subject: "News" });
    expect(rows.find((r) => r.id === again)!.name).toBe("Newsletter (copy 2)");
  });

  it("needs access: others can't see the original or add copies", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Private"));
    const form = await as(owner, (tx) => createForm(tx, scope(), "Private form"));
    const bc = await as(owner, (tx) => createBroadcast(tx, scope(), "Private broadcast"));
    for (const user of [outsider, viewer]) {
      await expect(as(user, (tx) => duplicateWorkflow(tx, scope(user), wf))).rejects.toThrow(/isn't there any more|don't have access/);
      await expect(as(user, (tx) => duplicateForm(tx, scope(user), form))).rejects.toThrow(/isn't there any more|don't have access/);
      await expect(as(user, (tx) => duplicateBroadcast(tx, scope(user), bc))).rejects.toThrow(/isn't there any more|don't have access/);
    }
    expect(await t.admin.$count(workflows, eq(workflows.name, "Private (copy)"))).toBe(0);
  });

  it("courses: a draft copy with its modules, lessons and bundle courses, without students", async () => {
    const { courses, courseModules, courseLessons, courseBundleItems, courseEnrollments } = await import("@asr/db");
    const c = scope();
    const extra = await as(owner, (tx) => createCourse(tx, c, "Bonus"));
    const id = await as(owner, (tx) => createCourse(tx, c, "Fertility basics"));
    const course = (await as(owner, (tx) => getCourse(tx, subAccountId, id)))!;
    const m1 = course.modules[0]!.id;
    await as(owner, (tx) => updateCourse(tx, subAccountId, id, { title: "Fertility basics", description: "Start here", coverImageUrl: "", status: "published", lessonsInOrder: true, videoCompletion: "auto" }));
    await as(owner, (tx) => updateModule(tx, subAccountId, m1, { title: "Week 1", dripDays: 0 }));
    await as(owner, (tx) => addModule(tx, c, id, "Week 2"));
    const m2 = (await as(owner, (tx) => getCourse(tx, subAccountId, id)))!.modules[1]!.id;
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 7 }));
    const l1 = await as(owner, (tx) => addLesson(tx, c, id, m1, "Welcome"));
    await as(owner, (tx) => updateLesson(tx, subAccountId, l1, { title: "Welcome", videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "Hi", attachments: [{ name: "Workbook", url: "https://example.com/w.pdf" }], freePreview: true }));
    await as(owner, (tx) => addLesson(tx, c, id, m2, "Live Q&A"));
    await as(owner, (tx) => setBundleCourses(tx, c, id, [extra]));
    await as(owner, (tx) => enrollByEmail(tx, c, id, { email: "asha@example.com", name: "Asha" }));

    const copy = await as(owner, (tx) => duplicateCourse(tx, c, id));
    const [row] = await t.admin.select().from(courses).where(eq(courses.id, copy));
    expect(row).toMatchObject({ title: "Fertility basics (copy)", status: "draft", description: "Start here", lessonsInOrder: true, videoCompletion: "auto" });
    const mods = await t.admin.select().from(courseModules).where(eq(courseModules.courseId, copy));
    expect(mods.map((m) => [m.title, m.dripDays]).sort()).toEqual([["Week 1", 0], ["Week 2", 7]]);
    const lessons = await t.admin.select().from(courseLessons).where(eq(courseLessons.courseId, copy));
    expect(lessons.map((l) => l.title).sort()).toEqual(["Live Q&A", "Welcome"]);
    const welcome = lessons.find((l) => l.title === "Welcome")!;
    expect(welcome).toMatchObject({ videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "Hi", freePreview: true, attachments: [{ name: "Workbook", url: "https://example.com/w.pdf" }] });
    expect(mods.find((m) => m.id === welcome.moduleId)!.title).toBe("Week 1");
    expect((await t.admin.select().from(courseBundleItems).where(eq(courseBundleItems.bundleId, copy))).map((i) => i.courseId)).toEqual([extra]);
    expect(await t.admin.$count(courseEnrollments, eq(courseEnrollments.courseId, copy))).toBe(0);
    // The original is untouched; others can't copy it.
    expect(await t.admin.$count(courseLessons, eq(courseLessons.courseId, id))).toBe(2);
    for (const user of [outsider, viewer]) await expect(as(user, (tx) => duplicateCourse(tx, scope(user), id))).rejects.toThrow(/isn't there any more|don't have access/);
  });

  it("products: a copy with the same price and settings, its Razorpay plan made afresh", async () => {
    const { products } = await import("@asr/db");
    const c = scope();
    const id = await as(owner, (tx) => createProduct(tx, c, { name: "Monthly coaching", description: "Calls", price: 2999, currency: "INR", provider: "razorpay", tags: ["vip"], successMessage: "Thanks!", redirectUrl: null, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }));
    await t.admin.update(products).set({ razorpayPlanId: "plan_X", razorpayPlanKey: "k", stockLimit: 20 }).where(eq(products.id, id));
    const copy = await as(owner, (tx) => duplicateProduct(tx, c, id));
    expect(copy.name).toBe("Monthly coaching (copy)");
    const [row] = await t.admin.select().from(products).where(eq(products.id, copy.id));
    expect(row).toMatchObject({ amount: 299900, currency: "INR", description: "Calls", tags: ["vip"], successMessage: "Thanks!", billing: "subscription", billingInterval: "month", stockLimit: 20, status: "active", razorpayPlanId: null, razorpayPlanKey: null });
    for (const user of [outsider, viewer]) await expect(as(user, (tx) => duplicateProduct(tx, scope(user), id))).rejects.toThrow(/isn't there any more|don't have access/);
  });

  it("pages: a draft copy at its own address; tracking code only for people allowed to add it", async () => {
    const { pages } = await import("@asr/db");
    const c = scope();
    const orig = await as(owner, (tx) => createPage(tx, c, { title: "Free masterclass", slug: "masterclass", content: emptyPage() }));
    await t.admin.update(pages).set({ content: sql`content || '{"headCode":"<script>/*pixel*/</script>"}'::jsonb` }).where(eq(pages.id, orig.id));
    await as(owner, (tx) => publishPage(tx, subAccountId, orig.id));
    const copy = await as(owner, (tx) => duplicatePage(tx, c, orig.id));
    expect(copy.slug).toBe("masterclass-copy");
    const [row] = await t.admin.select().from(pages).where(eq(pages.id, copy.id));
    expect(row).toMatchObject({ title: "Free masterclass (copy)", publishedAt: null, publishedContent: null });
    const canCode = (await as(owner, (tx) => tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, 'funnels.custom_code') as ok`)))[0]!.ok;
    expect((row!.content as { headCode?: string }).headCode).toBe(canCode ? "<script>/*pixel*/</script>" : undefined);
    const [o] = await t.admin.select().from(pages).where(eq(pages.id, orig.id));
    expect((row!.content as { sections?: unknown[] }).sections).toEqual((o!.content as { sections?: unknown[] }).sections);
    // Copying again, or copying the copy, finds the next free address.
    expect((await as(owner, (tx) => duplicatePage(tx, c, orig.id))).slug).toBe("masterclass-copy-2");
    expect((await as(owner, (tx) => duplicatePage(tx, c, copy.id))).slug).toBe("masterclass-copy-3");
    for (const user of [outsider, viewer]) await expect(as(user, (tx) => duplicatePage(tx, scope(user), orig.id))).rejects.toThrow(/isn't there any more|don't have access/);
  });
});

