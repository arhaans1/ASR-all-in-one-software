import { forms, pages, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, duplicateFunnelStep, funnelStepDetails, getFunnel, instantiateFunnelTemplate, moveFunnelStepToFunnel, saveFunnelStepSettings, ymdInZone, zonedTimeToUtc } from "../src";

process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let funnelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const funnel = async (id = funnelId) => (await as((tx) => getFunnel(tx, subAccountId, id)))!;
const eventIn5Days = () => zonedTimeToUtc(ymdInZone(new Date(Date.now() + 5 * 86_400_000), "Asia/Kolkata"), "19:00", "Asia/Kolkata").toISOString();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class", settings: { eventStart: eventIn5Days() } }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("funnel step panel", () => {
  it("lists each step's page details: forms and where they send people, the next step, search details", async () => {
    const f = await funnel();
    const details = await as((tx) => funnelStepDetails(tx, subAccountId, funnelId));
    expect(details.map((d) => d.stepId)).toEqual(f.steps.map((s) => s.id));
    const reg = f.steps.find((s) => s.key === "registration")!;
    const thanks = f.steps.find((s) => s.key === "thank_you")!;
    const d = details.find((x) => x.stepId === reg.id)!;
    expect(d.pageId).toBe(reg.pageId);
    expect(d.next).toEqual({ stepId: thanks.id, name: thanks.name });
    expect(d.forms.length).toBeGreaterThan(0);
    expect(d.forms[0]!.redirectUrl).toContain(`/p/${subAccountId}/${thanks.slug}`);
    expect(d.changed).toBe(false);
    expect(d.ab).toBeNull();
    // Someone outside the account sees nothing.
    await expect(as((tx) => funnelStepDetails(tx, subAccountId, funnelId), outsider)).rejects.toThrow();
  });

  it("saves the quick settings in one go: name, address (the forms follow), search and share details", async () => {
    const f = await funnel();
    const thanks = f.steps.find((s) => s.key === "thank_you")!;
    const r = await as((tx) =>
      saveFunnelStepSettings(tx, subAccountId, funnelId, thanks.id, { name: "You're in", slug: "youre-in", seoTitle: "You're in!", seoDescription: "See you there", seoImage: "https://cdn.example.com/og.png", noindex: true }),
    );
    expect(r.changed.sort()).toEqual(["address", "name", "seo"]);
    expect(r.previousSlug).toBe(thanks.slug);
    const [p] = await t.admin.select({ slug: pages.slug, content: pages.content }).from(pages).where(eq(pages.id, thanks.pageId!));
    expect(p!.slug).toBe("youre-in");
    expect((p!.content as { seo: unknown }).seo).toMatchObject({ title: "You're in!", description: "See you there", image: "https://cdn.example.com/og.png", noindex: true });
    const regForm = (await funnel()).forms[0]!;
    const [form] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, regForm.id));
    expect((form!.settings as { redirectUrl: string }).redirectUrl).toMatch(/\/youre-in$/);
    // Nothing changed: nothing saved.
    expect((await as((tx) => saveFunnelStepSettings(tx, subAccountId, funnelId, thanks.id, { name: "You're in", slug: "youre-in", seoTitle: "You're in!" }))).changed).toEqual([]);
    // Bad input and outsiders are refused.
    await expect(as((tx) => saveFunnelStepSettings(tx, subAccountId, funnelId, thanks.id, { seoImage: "javascript:alert(1)" }))).rejects.toThrow(/https/);
    await expect(as((tx) => saveFunnelStepSettings(tx, subAccountId, funnelId, thanks.id, { name: "Hacked" }), outsider)).rejects.toThrow();
    expect((await funnel()).steps.find((s) => s.id === thanks.id)!.name).toBe("You're in");
  });

  it("moves a step to another funnel: it leaves this one, both funnels' forms follow", async () => {
    const other = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "blank", name: "Bonus funnel" }))).id;
    const f = await funnel();
    const thanks = f.steps.find((s) => s.name === "You're in")!;
    const r = await as((tx) => moveFunnelStepToFunnel(tx, subAccountId, funnelId, thanks.id, other));
    expect(r).toMatchObject({ stepId: thanks.id, funnelId: other, funnelName: "Bonus funnel", position: 0 });
    const after = await funnel();
    expect(after.steps.some((s) => s.id === thanks.id)).toBe(false);
    const target = await funnel(other);
    expect(target.steps.map((s) => s.pageId)).toEqual([thanks.pageId]);
    // The registration form no longer sends people to the moved page.
    const [form] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, after.forms[0]!.id));
    expect((form!.settings as { redirectUrl: string | null }).redirectUrl ?? "").not.toMatch(/\/youre-in$/);
    // Not to the same funnel, not by outsiders.
    await expect(as((tx) => moveFunnelStepToFunnel(tx, subAccountId, other, thanks.id, other))).rejects.toThrow(/another funnel/);
    await expect(as((tx) => moveFunnelStepToFunnel(tx, subAccountId, other, thanks.id, funnelId), outsider)).rejects.toThrow();
    // Back again, at the second place.
    await as((tx) => moveFunnelStepToFunnel(tx, subAccountId, other, thanks.id, funnelId, { position: 1 }));
    expect((await funnel()).steps[1]!.id).toBe(thanks.id);
  });

  it("copies a step to another funnel: a new draft page at the end there, the original stays", async () => {
    const other = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "blank", name: "Copy target" }))).id;
    const f = await funnel();
    const thanks = f.steps.find((s) => s.name === "You're in")!;
    const r = await as((tx) => duplicateFunnelStep(tx, scope(), funnelId, thanks.id, { toFunnelId: other }));
    expect(r).toMatchObject({ funnelId: other, funnelName: "Copy target" });
    expect((await funnel()).steps.map((s) => s.id)).toEqual(f.steps.map((s) => s.id));
    const target = await funnel(other);
    expect(target.steps.map((s) => s.name)).toEqual(["You're in"]);
    const copy = target.steps[0]!;
    expect(copy.pageId).toBe(r!.pageId);
    expect(copy.pageId).not.toBe(thanks.pageId);
    const [pg] = await t.admin.select({ title: pages.title, publishedAt: pages.publishedAt }).from(pages).where(eq(pages.id, copy.pageId!));
    expect(pg).toEqual({ title: "Copy target: You're in", publishedAt: null });
    // Not by outsiders.
    await expect(as((tx) => duplicateFunnelStep(tx, scope(), funnelId, thanks.id, { toFunnelId: other }), outsider)).rejects.toThrow();
  });
});
