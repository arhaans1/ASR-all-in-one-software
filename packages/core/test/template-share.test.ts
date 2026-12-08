import { agencyMembers, customValues, forms, snapshots, withUser, workflows, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  captureSnapshot,
  createAgency,
  createSubAccount,
  importSharedSnapshot,
  listSnapshots,
  loadSnapshot,
  shareSnapshot,
  sharedTemplateInfo,
  shareTokenFrom,
  templateImportAgencies,
} from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let other: string;
let stranger: string;
let agencyId: string;
let otherAgency: string;
let source: string;
let snapshotId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  other = await t.createUser("other@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  otherAgency = await as(other, (tx) => createAgency(tx, { name: "Growth Co", slug: "growth" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  source = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Template clinic" }));
  const tenant = { agencyId, subAccountId: source };
  await t.admin.insert(customValues).values({ ...tenant, key: "api_key", name: "API key", value: "sk_live_secret" });
  const form = (await t.admin.insert(forms).values({ ...tenant, name: "Book a call", fields: [{ key: "email", type: "email" }] }).returning())[0]!.id;
  await t.admin.insert(workflows).values({
    ...tenant,
    name: "Follow up",
    status: "draft",
    trigger: { type: "form_submitted", formId: form },
    steps: [
      { id: "s1", type: "webhook", url: "https://hooks.example/a", secret: "hmac-secret" },
      { id: "s2", type: "custom_webhook", method: "POST", url: "https://api.example/x", headers: [{ key: "Authorization", value: "Bearer abc" }], body: "{}" },
    ],
  });
  snapshotId = await as(owner, (tx) => captureSnapshot(tx, agencyId, { name: "Clinic starter", sourceSubAccountId: source, categories: ["workflows", "custom_values"] }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("template share links", () => {
  it("only people who manage templates turn a link on or off; a new link replaces the old one", async () => {
    expect(await errorOf(as(other, (tx) => shareSnapshot(tx, snapshotId, true)))).toMatch(/not allowed|isn't allowed|permission/i);
    const first = (await as(owner, (tx) => shareSnapshot(tx, snapshotId, true)))!;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    const second = (await as(owner, (tx) => shareSnapshot(tx, snapshotId, true)))!;
    expect(second).not.toBe(first);
    expect(await as(other, (tx) => sharedTemplateInfo(tx, first))).toBeNull();
    expect((await as(owner, (tx) => listSnapshots(tx, agencyId)))[0]!.share_token).toBe(second);
    expect(shareTokenFrom(`https://app.example/templates/shared/${second.toUpperCase()}?x=1`)).toBe(second);
    expect(shareTokenFrom("nothing here")).toBeNull();
  });

  it("anyone signed in with the link sees what it holds; importing needs template rights in the agency", async () => {
    const token = (await as(owner, (tx) => listSnapshots(tx, agencyId)))[0]!.share_token!;
    const info = await as(stranger, (tx) => sharedTemplateInfo(tx, token));
    expect(info).toMatchObject({ name: "Clinic starter", agency_name: "ASR" });
    expect(info!.counts).toMatchObject({ workflows: 1, custom_values: 1 });
    // The stranger manages no agency: nothing to import into, and importing into someone else's agency is refused.
    expect(await as(stranger, (tx) => templateImportAgencies(tx))).toHaveLength(0);
    expect(await errorOf(as(stranger, (tx) => importSharedSnapshot(tx, token, otherAgency)))).toMatch(/not allowed|isn't allowed|permission/i);
    // Its own agency already has it.
    expect(await errorOf(as(owner, (tx) => importSharedSnapshot(tx, token, agencyId)))).toMatch(/already in your agency/);
    expect(await errorOf(as(other, (tx) => importSharedSnapshot(tx, "abc", otherAgency)))).toMatch(/isn't a template share link/);
  });

  it("imports a copy without secrets or the original's ids, which loads into the importer's accounts", async () => {
    const token = (await as(owner, (tx) => listSnapshots(tx, agencyId)))[0]!.share_token!;
    expect((await as(other, (tx) => templateImportAgencies(tx))).map((a) => a.name)).toEqual(["Growth Co"]);
    const copyId = await as(other, (tx) => importSharedSnapshot(tx, token, otherAgency));
    const again = await as(other, (tx) => importSharedSnapshot(tx, token, otherAgency));
    const list = await as(other, (tx) => listSnapshots(tx, otherAgency));
    expect(list.map((s) => s.name).sort()).toEqual(["Clinic starter", "Clinic starter (shared)"]);
    const mine = list.find((s) => s.id === copyId)!;
    expect(mine).toMatchObject({ imported_from: "Clinic starter · ASR", source_live: false, share_token: null });

    const [row] = await t.admin.select().from(snapshots).where(eq(snapshots.id, copyId));
    const text = JSON.stringify(row!.contents);
    expect(row!.sourceSubAccountId).toBeNull();
    expect(text).not.toContain(source);
    expect(text).not.toContain(agencyId);
    expect(text).not.toContain("sk_live_secret");
    expect(text).not.toContain("hmac-secret");
    expect(text).not.toContain("Bearer abc");
    expect(text).toContain("https://api.example/x"); // The rest of the step stays.
    expect(text).toContain('"key":"Authorization"');

    // The importing agency loads it like any template; the sharing agency can't see the copy.
    const client = await as(other, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Growth client" }));
    const counts = await as(other, (tx) => loadSnapshot(tx, copyId, client));
    expect(counts).toMatchObject({ workflows: 1 });
    const [wf] = await t.admin.select().from(workflows).where(eq(workflows.subAccountId, client));
    expect(wf).toMatchObject({ agencyId: otherAgency, status: "draft" });
    expect(await as(owner, (tx) => tx.select().from(snapshots).where(eq(snapshots.id, again)))).toHaveLength(0);
    const [cv] = await t.admin.select().from(customValues).where(eq(customValues.subAccountId, client));
    expect(cv).toMatchObject({ key: "api_key", value: "" });
  });

  it("stops working when sharing is turned off or the template is deleted", async () => {
    const token = (await as(owner, (tx) => listSnapshots(tx, agencyId)))[0]!.share_token!;
    await as(staff, (tx) => shareSnapshot(tx, snapshotId, false));
    expect(await as(other, (tx) => sharedTemplateInfo(tx, token))).toBeNull();
    expect(await errorOf(as(other, (tx) => importSharedSnapshot(tx, token, otherAgency)))).toMatch(/no longer works/);
    const next = (await as(owner, (tx) => shareSnapshot(tx, snapshotId, true)))!;
    await as(owner, (tx) => tx.execute(sql`select app.delete_snapshot(${snapshotId}::uuid)`));
    expect(await as(other, (tx) => sharedTemplateInfo(tx, next))).toBeNull();
    // Signed-out visitors can't call any of it.
    expect(await errorOf(t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local role anon`);
      await tx.execute(sql`select * from app.snapshot_share_info(${next})`);
    }))).toMatch(/permission/);
  });
});
