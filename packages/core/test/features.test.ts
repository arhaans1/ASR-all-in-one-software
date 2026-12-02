import { agencyMembers, contacts, platformAdmins, subAccountFeatures, subAccountMembers, supportGrants, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyEntitlements,
  createAgency,
  createSubAccount,
  deleteClientPlan,
  featureStates,
  getSubAccountAccess,
  listClientPlans,
  listSubAccountPlans,
  saveClientPlan,
  setAgencyFeature,
  setAgencySuperadminKey,
  setPlanFeature,
  setSubAccountFeature,
  setSubAccountPlan,
} from "../src";

let t: TestDb;
const u: Record<"owner" | "staff" | "member" | "platform", string> = {} as never;
let agencyId: string;
const subs: Record<"on" | "locked" | "hidden", string> = {} as never;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const can = (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const contactNames = (userId: string, sub: string) => as(userId, async (tx) => (await tx.select({ n: contacts.firstName, s: contacts.subAccountId }).from(contacts)).filter((r) => r.s === sub).map((r) => r.n));

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "member", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  for (const k of ["on", "locked", "hidden"] as const) subs[k] = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: `Account ${k}` }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  for (const s of Object.values(subs)) {
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: s, userId: u.member, role: "user", modules: ["contacts", "conversations", "calendars"] });
    await as(u.owner, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: s, firstName: `Lead in ${s.slice(0, 4)}` }));
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("client plans and one-account changes", () => {
  it("a fixture with all three states: enabled works, locked and hidden close the module (menus, can, RLS)", async () => {
    const planId = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Basic", price: 999, interval: "month" }));
    await as(u.owner, (tx) => setPlanFeature(tx, planId, "contacts", "locked"));
    await as(u.owner, (tx) => setSubAccountPlan(tx, subs.locked, planId));
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.hidden, "contacts", "hidden"));

    const state = async (s: string) => (await as(u.member, (tx) => featureStates(tx, s))).contacts;
    expect([await state(subs.on), await state(subs.locked), await state(subs.hidden)]).toEqual(["enabled", "locked", "hidden"]);

    for (const who of [u.member, u.owner]) {
      expect(await can(who, subs.on, "contacts.view")).toBe(true);
      expect(await can(who, subs.locked, "contacts.view")).toBe(false);
      expect(await can(who, subs.hidden, "contacts.edit")).toBe(false);
      // RLS closes the data too, not just the menu.
      expect(await contactNames(who, subs.on)).toHaveLength(1);
      expect(await contactNames(who, subs.locked)).toEqual([]);
      expect(await contactNames(who, subs.hidden)).toEqual([]);
    }
    // Writes are blocked as well.
    expect(await errorOf(as(u.member, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: subs.locked, firstName: "Sneaky" })))).toMatch(/row-level security/i);
    // Other modules are untouched.
    expect(await can(u.member, subs.locked, "conversations.view")).toBe(true);

    // The app's access: hidden modules are gone, locked ones are reported as locked (upgrade prompt).
    const access = await as(u.member, (tx) => getSubAccountAccess(tx, u.member, subs.locked));
    expect(access!.modules).not.toContain("contacts");
    expect(access!.modules).toContain("conversations");
    expect(access!.features.contacts).toBe("locked");

    // The plan is listed with its feature and account count; an account on it can't be deleted from under it.
    const plans = await as(u.owner, (tx) => listClientPlans(tx, agencyId));
    expect(plans).toMatchObject([{ id: planId, name: "Basic", price: 999, accounts: 1, features: { contacts: "locked" } }]);
    expect(await errorOf(as(u.owner, (tx) => deleteClientPlan(tx, planId)))).toMatch(/move client accounts off/i);
    const accounts = await as(u.owner, (tx) => listSubAccountPlans(tx, agencyId));
    expect(accounts.find((a) => a.id === subs.hidden)!.features).toEqual({ contacts: "hidden" });

    // Back to normal.
    await as(u.owner, (tx) => setSubAccountPlan(tx, subs.locked, null));
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.hidden, "contacts", null));
    await as(u.owner, (tx) => deleteClientPlan(tx, planId));
    expect(await can(u.member, subs.locked, "contacts.view")).toBe(true);
    expect(await contactNames(u.member, subs.hidden)).toHaveLength(1);
  });

  it("only people with saas_plans.manage change plans; client members never can", async () => {
    expect(await errorOf(as(u.member, (tx) => saveClientPlan(tx, agencyId, null, { name: "Mine", price: 0, interval: "month" })))).toMatch(/permission to do that/);
    expect(await errorOf(as(u.member, (tx) => setSubAccountFeature(tx, subs.on, "contacts", "hidden")))).toMatch(/permission to do that/);
    // Agency staff (agency admin) hold saas_plans.manage.
    const id = await as(u.staff, (tx) => saveClientPlan(tx, agencyId, null, { name: "Staff plan", price: 0, interval: "year" }));
    await as(u.staff, (tx) => deleteClientPlan(tx, id));
    // Nobody writes the tables directly.
    expect(await errorOf(as(u.owner, (tx) => tx.insert(subAccountFeatures).values({ agencyId, subAccountId: subs.on, featureKey: "contacts", state: "hidden" })))).toMatch(/permission denied/i);
  });
});

describe("agency entitlements (platform owner)", () => {
  it("hiding or locking a feature for the agency applies to every client account, and nothing below can reveal it", async () => {
    expect(await errorOf(as(u.owner, (tx) => setAgencyFeature(tx, agencyId, "calendars", "hidden")))).toMatch(/only the platform owner/i);
    await as(u.platform, (tx) => setAgencyFeature(tx, agencyId, "calendars", "hidden"));
    for (const s of Object.values(subs)) {
      expect((await as(u.member, (tx) => featureStates(tx, s))).calendars).toBe("hidden");
      expect(await can(u.member, s, "calendars.view")).toBe(false);
      expect(await can(u.owner, s, "calendars.view")).toBe(false);
    }
    // An account or plan can't be set above the entitlement…
    expect(await errorOf(as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "calendars", "enabled")))).toMatch(/above your agency/i);
    expect(await errorOf(as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "calendars", "locked")))).toMatch(/above your agency/i);
    const planId = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Pro", price: 4999, interval: "month" }));
    expect(await errorOf(as(u.owner, (tx) => setPlanFeature(tx, planId, "calendars", "enabled")))).toMatch(/above your agency/i);
    // …and even a row written behind the checks doesn't reveal it (the state is capped at read time).
    await t.admin.insert(subAccountFeatures).values({ agencyId, subAccountId: subs.on, featureKey: "calendars", state: "enabled" });
    expect((await as(u.member, (tx) => featureStates(tx, subs.on))).calendars).toBe("hidden");
    expect(await can(u.member, subs.on, "calendars.view")).toBe(false);

    // Locked at agency level: accounts can be locked or hidden, never enabled.
    await as(u.platform, (tx) => setAgencyFeature(tx, agencyId, "calendars", "locked"));
    expect((await as(u.member, (tx) => featureStates(tx, subs.on))).calendars).toBe("locked");
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.hidden, "calendars", "hidden"));
    expect((await as(u.member, (tx) => featureStates(tx, subs.hidden))).calendars).toBe("hidden");

    const ent = await as(u.owner, (tx) => agencyEntitlements(tx, agencyId));
    expect(ent.find((e) => e.key === "calendars")).toMatchObject({ override: "locked", state: "locked" });

    // Cleared: back to the plan default (enabled), and the account's own settings apply again.
    await as(u.platform, (tx) => setAgencyFeature(tx, agencyId, "calendars", null));
    expect((await as(u.member, (tx) => featureStates(tx, subs.on))).calendars).toBe("enabled");
    expect((await as(u.member, (tx) => featureStates(tx, subs.hidden))).calendars).toBe("hidden");
    expect(await can(u.member, subs.on, "calendars.view")).toBe(true);
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.hidden, "calendars", null));
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "calendars", null));
    await as(u.owner, (tx) => deleteClientPlan(tx, planId));
  });

  it("a feature gating one key (unofficial WhatsApp) closes that key only", async () => {
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "conversations.whatsapp_qr", true));
    expect(await can(u.owner, subs.on, "conversations.whatsapp_qr")).toBe(true);
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "whatsapp_qr", "locked"));
    expect(await can(u.owner, subs.on, "conversations.whatsapp_qr")).toBe(false);
    expect(await can(u.owner, subs.on, "conversations.view")).toBe(true);
    expect(await can(u.owner, subs.on, "conversations.send")).toBe(true);
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "whatsapp_qr", null));
    expect(await can(u.owner, subs.on, "conversations.whatsapp_qr")).toBe(true);
  });

  it("platform admins (with a support grant) don't see hidden or locked modules either", async () => {
    await t.admin.insert(supportGrants).values({ agencyId, platformUserId: u.platform, expiresAt: new Date(Date.now() + 3_600_000) });
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "contacts", "locked"));
    expect(await contactNames(u.platform, subs.on)).toEqual([]);
    const access = await as(u.platform, (tx) => getSubAccountAccess(tx, u.platform, subs.on));
    expect(access!.modules).not.toContain("contacts");
    await as(u.owner, (tx) => setSubAccountFeature(tx, subs.on, "contacts", null));
    expect(await contactNames(u.platform, subs.on)).toHaveLength(1);
  });

  it("feature helpers aren't callable by visitors", async () => {
    const rows = await t.admin.execute<{ fn: string; ok: boolean }>(sql`
      select f as fn, has_function_privilege('anon', f, 'execute') as ok from unnest(array[
        'app.state_rank(text)', 'app.feature_state(uuid,text)', 'app.agency_feature_state(uuid,text)', 'app.key_features_enabled(uuid,text,text)',
        'app.sub_account_feature_states(uuid)', 'app.set_agency_feature(uuid,text,text)', 'app.set_sub_account_feature(uuid,text,text)']) f`);
    expect(rows.filter((r) => r.ok)).toEqual([]);
  });
});
