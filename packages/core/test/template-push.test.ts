import { agencyMembers, customValues, forms, funnelSteps, funnels, pages, snapshotCopies, subAccountMembers, withUser, workflows, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { captureSnapshot, createAgency, createSubAccount, listSnapshots, loadSnapshot, pushSnapshot, refreshSnapshot, snapshotAccounts } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let clientAdmin: string;
let agencyId: string;
let source: string;
let accA: string;
let accB: string;
let snapshotId: string;
const ids: Record<"form" | "page" | "workflow" | "funnel", string> = {} as never;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const copyOf = async (sub: string, kind: string, sourceId: string) =>
  (await t.admin.select().from(snapshotCopies).where(and(eq(snapshotCopies.subAccountId, sub), eq(snapshotCopies.kind, kind), eq(snapshotCopies.sourceId, sourceId))))[0]?.copyId;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  clientAdmin = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  source = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Template clinic" }));
  accA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  accB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: accA, userId: clientAdmin, role: "admin" });

  const tenant = { agencyId, subAccountId: source };
  await t.admin.insert(customValues).values({ ...tenant, key: "join_link", name: "Join link", value: "https://meet.example/abc" });
  ids.form = (await t.admin.insert(forms).values({ ...tenant, name: "Book a call", fields: [{ key: "email", type: "email" }] }).returning())[0]!.id;
  ids.page = (await t.admin.insert(pages).values({ ...tenant, title: "Webinar", slug: "webinar", content: { blocks: [{ type: "form", formId: ids.form }] }, publishedContent: { blocks: [] }, publishedAt: new Date() }).returning())[0]!.id;
  ids.workflow = (await t.admin.insert(workflows).values({ ...tenant, name: "Follow up", status: "draft", trigger: { type: "form_submitted", formId: ids.form }, steps: [{ type: "wait", minutes: 5 }] }).returning())[0]!.id;
  ids.funnel = (await t.admin.insert(funnels).values({ ...tenant, name: "Free webinar", type: "free_webinar" }).returning())[0]!.id;
  await t.admin.insert(funnelSteps).values({ ...tenant, funnelId: ids.funnel, position: 0, key: "register", name: "Register", kind: "page", pageId: ids.page });

  snapshotId = await as(owner, (tx) => captureSnapshot(tx, agencyId, { name: "Clinic starter", sourceSubAccountId: source, categories: ["funnels"] }));
  await as(owner, (tx) => loadSnapshot(tx, snapshotId, accA));
  await as(owner, (tx) => loadSnapshot(tx, snapshotId, accB));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("template copies", () => {
  it("loading remembers which rows came from which template rows", async () => {
    const pageA = await copyOf(accA, "pages", ids.page);
    expect(pageA).toBeTruthy();
    expect((await t.admin.select().from(pages).where(eq(pages.id, pageA!)))[0]!.subAccountId).toBe(accA);
    expect(await copyOf(accB, "funnels", ids.funnel)).toBeTruthy();
    // Only people who manage templates see the copies; a client admin doesn't, and nobody writes them directly.
    expect((await as(staff, (tx) => tx.select().from(snapshotCopies))).length).toBeGreaterThan(0);
    expect(await as(clientAdmin, (tx) => tx.select().from(snapshotCopies))).toHaveLength(0);
    expect(await errorOf(as(owner, (tx) => tx.execute(sql`delete from snapshot_copies`)))).toMatch(/permission/);
    expect((await as(staff, (tx) => snapshotAccounts(tx, snapshotId))).map((a) => a.name)).toEqual(["Clinic A", "Clinic B"]);
    expect(await as(clientAdmin, (tx) => snapshotAccounts(tx, snapshotId))).toHaveLength(0);
  });
});

describe("pushing updates", () => {
  it("refreshes the template, then updates copies nobody changed, adds new items and leaves edited and live ones alone", async () => {
    // The agency improves the template account.
    await t.admin.update(forms).set({ fields: [{ key: "email", type: "email" }, { key: "phone", type: "phone" }] }).where(eq(forms.id, ids.form));
    await t.admin.update(pages).set({ title: "Free webinar", content: { blocks: [{ type: "heading", text: "New" }, { type: "form", formId: ids.form }] } }).where(eq(pages.id, ids.page));
    await t.admin.update(workflows).set({ steps: [{ type: "wait", minutes: 10 }] }).where(eq(workflows.id, ids.workflow));
    const quiz = (await t.admin.insert(forms).values({ agencyId, subAccountId: source, name: "Quiz", fields: [] }).returning())[0]!.id;

    // Clinic A changed its page; Clinic B switched its automation on and published its page unchanged.
    const pageA = (await copyOf(accA, "pages", ids.page))!;
    await t.admin.update(pages).set({ content: { blocks: [{ type: "heading", text: "Clinic A's own" }] } }).where(eq(pages.id, pageA));
    const wfB = (await copyOf(accB, "workflows", ids.workflow))!;
    await t.admin.update(workflows).set({ status: "active" }).where(eq(workflows.id, wfB));
    const pageB = (await copyOf(accB, "pages", ids.page))!;
    await t.admin.update(pages).set({ publishedContent: { blocks: [{ type: "heading", text: "Live B" }] }, publishedAt: new Date() }).where(eq(pages.id, pageB));

    expect(await errorOf(as(clientAdmin, (tx) => refreshSnapshot(tx, snapshotId)))).toMatch(/permission/);
    expect(await as(staff, (tx) => refreshSnapshot(tx, snapshotId))).toBe(2);
    const [listed] = await as(staff, (tx) => listSnapshots(tx, agencyId));
    expect(listed).toMatchObject({ version: 2, accounts: 2, source_live: true });
    expect(listed!.counts.forms).toBe(2);

    // Only people who manage templates; never the template's own account; only this agency's accounts.
    expect(await errorOf(as(clientAdmin, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accA] })))).toMatch(/permission/);
    expect(await errorOf(as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accA, source] })))).toMatch(/own account/);
    const other = await as(owner, (tx) => createAgency(tx, { name: "Other", slug: "other-push" }));
    const otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId: other, name: "Not this agency" }));
    expect(await errorOf(as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [otherSub] })))).toMatch(/client accounts/);

    const results = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accB, accA] }));
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(byName["Clinic A"]).toMatchObject({ added: 1, updated: 2, kept: 1, live: 0 });
    expect(byName["Clinic B"]).toMatchObject({ added: 1, updated: 2, kept: 0, live: 1 });

    // Clinic A: form and automation updated (pointing at Clinic A's own form), its own page kept, the quiz added.
    const formA = (await copyOf(accA, "forms", ids.form))!;
    expect((await t.admin.select().from(forms).where(eq(forms.id, formA)))[0]!.fields).toHaveLength(2);
    const wfA = (await t.admin.select().from(workflows).where(eq(workflows.id, (await copyOf(accA, "workflows", ids.workflow))!)))[0]!;
    expect(wfA.steps).toEqual([{ type: "wait", minutes: 10 }]);
    expect(wfA.trigger).toEqual({ type: "form_submitted", formId: formA });
    expect(wfA.status).toBe("draft");
    expect((await t.admin.select().from(pages).where(eq(pages.id, pageA)))[0]!.content).toEqual({ blocks: [{ type: "heading", text: "Clinic A's own" }] });
    const quizA = await copyOf(accA, "forms", quiz);
    expect((await t.admin.select().from(forms).where(eq(forms.id, quizA!)))[0]!.name).toBe("Quiz");

    // Clinic B: the live automation is untouched; the published page gets the new draft but visitors still see theirs.
    const wfBRow = (await t.admin.select().from(workflows).where(eq(workflows.id, wfB)))[0]!;
    expect(wfBRow).toMatchObject({ status: "active", steps: [{ type: "wait", minutes: 5 }] });
    const pageBRow = (await t.admin.select().from(pages).where(eq(pages.id, pageB)))[0]!;
    const formB = (await copyOf(accB, "forms", ids.form))!;
    expect(pageBRow.content).toEqual({ blocks: [{ type: "heading", text: "New" }, { type: "form", formId: formB }] });
    expect(pageBRow.publishedContent).toEqual({ blocks: [{ type: "heading", text: "Live B" }] });
    expect(pageBRow.title).toBe("Webinar");
    expect(pageBRow.slug).toBe("webinar");

    expect((await as(staff, (tx) => snapshotAccounts(tx, snapshotId))).map((a) => a.version)).toEqual([2, 2]);
  });

  it("pushing again changes nothing; an item the account deleted is added back", async () => {
    const again = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accA, accB] }));
    for (const r of again) expect(r).toMatchObject({ added: 0, updated: 0 });
    expect(again.find((r) => r.name === "Clinic A")).toMatchObject({ kept: 1 });
    expect(again.find((r) => r.name === "Clinic B")).toMatchObject({ live: 1 });

    const quizSource = (await t.admin.select().from(forms).where(and(eq(forms.subAccountId, source), eq(forms.name, "Quiz"))))[0]!.id;
    await t.admin.delete(forms).where(eq(forms.id, (await copyOf(accA, "forms", quizSource))!));
    const [r] = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accA] }));
    expect(r).toMatchObject({ added: 1, updated: 0 });
    expect(await t.admin.select().from(forms).where(and(eq(forms.subAccountId, accA), eq(forms.name, "Quiz")))).toHaveLength(1);
  });

  it("a published funnel isn't changed and gets no new steps", async () => {
    const funnelA = (await copyOf(accA, "funnels", ids.funnel))!;
    await t.admin.update(funnels).set({ status: "published", publishedAt: new Date() }).where(eq(funnels.id, funnelA));
    await t.admin.update(funnels).set({ settings: { note: "v3" } }).where(eq(funnels.id, ids.funnel));
    await t.admin.insert(funnelSteps).values({ agencyId, subAccountId: source, funnelId: ids.funnel, position: 1, key: "thanks", name: "Thanks", kind: "page", pageId: ids.page });
    await as(staff, (tx) => refreshSnapshot(tx, snapshotId));
    const [r] = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accA] }));
    expect(r).toMatchObject({ added: 0, live: 2 });
    expect(await t.admin.select().from(funnelSteps).where(eq(funnelSteps.funnelId, funnelA))).toHaveLength(1);
    // Clinic B's draft funnel gets both.
    const [b] = await as(staff, (tx) => pushSnapshot(tx, snapshotId, { subAccountIds: [accB] }));
    expect(b).toMatchObject({ added: 1, updated: 1 });
  });
});
