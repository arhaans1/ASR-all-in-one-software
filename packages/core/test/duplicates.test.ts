import { broadcasts, emailTemplates, forms, subAccountMembers, workflows, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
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
});
