import { domains, funnels, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  copyFunnelToAccount,
  createAgency,
  createSubAccount,
  createWebsite,
  duplicateFunnel,
  funnelLiveHost,
  funnelSettingsPatchSchema,
  funnelSettingsSchema,
  getFunnel,
  instantiateFunnelTemplate,
  listFunnelsOverview,
  pageLiveHost,
  publishFunnel,
  removeDomain,
  renameFunnel,
  setFunnelDomain,
  updateFunnelSettings,
} from "../src";

// A funnel's own domain (docs/FUNNELS.md "A funnel's domain") and changing only some of its settings, on a real database.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let other: string;
let funnelId: string;
const ids: Record<string, string> = {};
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const funnel = async (id = funnelId) => (await as((tx) => getFunnel(tx, sub, id)))!;
const pick = (key: string | null) => as((tx) => setFunnelDomain(tx, sub, funnelId, key && ids[key]!));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  other = await as((tx) => createSubAccount(tx, { agencyId, name: "Someone else" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "VSL", settings: { price: "₹149", videoUrl: "https://youtu.be/dQw4w9WgXcQ" } }))).id;
  const at = (d: number) => new Date(Date.UTC(2026, 0, d));
  const add = async (key: string, v: { hostname: string; status?: string; purpose?: string; createdAt: Date; subAccountId?: string }) => {
    const [row] = await t.admin.insert(domains).values({ agencyId, subAccountId: sub, status: "active", ...v }).returning({ id: domains.id });
    ids[key] = row!.id;
  };
  await add("first", { hostname: "first.example.test", createdAt: at(1) });
  await add("second", { hostname: "second.example.test", createdAt: at(2) });
  await add("site", { hostname: "website.example.test", createdAt: at(3) });
  await add("portal", { hostname: "community.example.test", purpose: "portal", createdAt: at(1) });
  await add("pending", { hostname: "pending.example.test", status: "pending", createdAt: at(1) });
  await add("other", { hostname: "other.example.test", createdAt: at(1), subAccountId: other });
  await as((tx) => createWebsite(tx, scope(), { name: "Site", domainId: ids.site }));
  await as((tx) => publishFunnel(tx, sub, funnelId, { allowPlaceholders: true }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("a funnel's domain", () => {
  const live = () => as((tx) => funnelLiveHost(tx, funnelId));

  it("is automatic until one is picked; then its links and checkout are on it", async () => {
    expect((await funnel()).domainId).toBeNull();
    expect(await live()).toBe("first.example.test");
    await pick("second");
    const f = await funnel();
    expect(f.domainId).toBe(ids.second);
    expect(await live()).toBe("second.example.test");
    const slug = f.steps.find((s) => s.key === "watch")!.slug!;
    expect(await withService(t.admin, (tx) => pageLiveHost(tx, sub, slug))).toBe("second.example.test");
    expect(f.settings.offerLink).toBe(`https://second.example.test/pay/${f.assets.productId}`);
    expect((await as((tx) => listFunnelsOverview(tx, sub)))[0]).toMatchObject({ domain: "second.example.test", domainId: ids.second });
    // A website's domain can be picked by hand (automatic never takes it).
    await pick("site");
    expect(await live()).toBe("website.example.test");
    await pick(null);
    expect(await live()).toBe("first.example.test");
    expect((await funnel()).settings.offerLink).toMatch(/^https:\/\/first\.example\.test\/pay\//);
  });

  it("refuses portal domains, ones that aren't live and other accounts' domains", async () => {
    await expect(pick("portal")).rejects.toThrow(/member portal/);
    await expect(pick("pending")).rejects.toThrow(/isn't live yet/);
    await expect(pick("other")).rejects.toThrow(/isn't connected to this client account/);
    await expect(as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "blank", name: "Nope", domainId: ids.portal }))).rejects.toThrow(/member portal/);
    // The database keeps it to the same client account whatever the app does.
    const direct = await t.admin.update(funnels).set({ domainId: ids.other }).where(eq(funnels.id, funnelId)).then(() => "ok", (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code);
    expect(direct).toBe("23503");
    expect((await funnel()).domainId).toBeNull();
  });

  it("a new funnel and a copy in the same account keep it; a copy in another account is automatic", async () => {
    const made = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "blank", name: "On second", domainId: ids.second }));
    expect((await funnel(made.id)).domainId).toBe(ids.second);
    const copy = await as((tx) => duplicateFunnel(tx, scope(), made.id));
    expect((await funnel(copy.id)).domainId).toBe(ids.second);
    const away = await as((tx) => copyFunnelToAccount(tx, scope(), made.id, other));
    expect((await as((tx) => getFunnel(tx, other, away.id)))!.domainId).toBeNull();
  });

  it("goes back to automatic while the domain isn't active, and for good once it's removed", async () => {
    await pick("second");
    await t.admin.update(domains).set({ status: "error" }).where(eq(domains.id, ids.second!));
    expect(await live()).toBe("first.example.test");
    await t.admin.update(domains).set({ status: "active" }).where(eq(domains.id, ids.second!));
    expect(await live()).toBe("second.example.test");
    await as((tx) => removeDomain(tx, sub, ids.second!));
    expect(await live()).toBe("first.example.test");
    expect((await funnel()).domainId).toBeNull();
  });
});

describe("changing some of a funnel's settings", () => {
  it("the patch schema never fills in a field that was left out", () => {
    expect(funnelSettingsPatchSchema.parse({})).toEqual({});
    expect(funnelSettingsPatchSchema.parse({ hostName: " Asha " })).toEqual({ hostName: "Asha" });
    expect(Object.keys(funnelSettingsPatchSchema.shape).sort()).toEqual(Object.keys(funnelSettingsSchema.shape).sort());
    // Values are still checked, and "" still clears.
    expect(funnelSettingsPatchSchema.safeParse({ joinLink: "nope" }).success).toBe(false);
    expect(funnelSettingsPatchSchema.parse({ joinLink: "" })).toEqual({ joinLink: "" });
  });

  it("keeps every other setting, tracking included, through a setting, name or domain change", async () => {
    const all = { eventTitle: "Class", timezone: "Asia/Dubai", durationMinutes: 45, whatsappGroupLink: "https://chat.whatsapp.com/x", hostName: "Asha", price: "₹299", bookAfterMinutes: 2.5, sendResourceEmail: false, autoEvents: { lead: false } };
    // Head code is saved on the Tracking tab, by people allowed to.
    await t.admin.update(funnels).set({ settings: sql`${funnels.settings} || '{"headCode":"<meta name=x>"}'::jsonb` }).where(eq(funnels.id, funnelId));
    await as((tx) => updateFunnelSettings(tx, scope(), funnelId, all));
    const before = (await funnel()).settings;
    expect(before).toMatchObject({ ...all, headCode: "<meta name=x>", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
    await as((tx) => updateFunnelSettings(tx, scope(), funnelId, { hostName: "Ravi", price: undefined }));
    expect((await funnel()).settings).toEqual({ ...before, hostName: "Ravi" });
    await as((tx) => renameFunnel(tx, sub, funnelId, "Renamed"));
    expect((await funnel()).settings).toEqual({ ...before, hostName: "Ravi" });
    // Two changes at the same moment both stay.
    await Promise.all([as((tx) => updateFunnelSettings(tx, scope(), funnelId, { eventTitle: "Class 2" })), as((tx) => updateFunnelSettings(tx, scope(), funnelId, { price: "₹399" })), as((tx) => updateFunnelSettings(tx, scope(), funnelId, { hostName: "Meera" }))]);
    expect((await funnel()).settings).toEqual({ ...before, eventTitle: "Class 2", price: "₹399", hostName: "Meera" });
    await as((tx) => updateFunnelSettings(tx, scope(), funnelId, { eventTitle: "Class", price: "₹299", hostName: "Ravi" }));
    // The checkout link follows the domain; nothing else moves.
    await pick("site");
    const { offerLink, ...rest } = (await funnel()).settings;
    const { offerLink: was, ...same } = before;
    expect(rest).toEqual({ ...same, hostName: "Ravi" });
    expect(offerLink).toBe(was.replace("first.example.test", "website.example.test"));
  });
});
