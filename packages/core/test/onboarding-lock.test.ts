import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  completeOnboarding,
  createAgency,
  createSubAccount,
  getOnboardingLock,
  getSubAccountAccess,
  onboardingHoldFor,
  onboardingLockAllows,
  onboardingLockHref,
  saveIntakeSection,
  setOnboardingLock,
  setSubAccountManagement,
  submitIntake,
  updateSubAccount,
} from "../src";

// Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock", 1207/1208).

describe("onboarding lock: which pages a locked client may open", () => {
  const sub = "11111111-2222-4333-8444-555555555555";
  it("lets the Onboarding tab, its old address, Team Chat and the Library through, and nothing else of the account (Help waits too)", () => {
    for (const ok of [`/s/${sub}/dashboard/onboarding`, `/s/${sub}/dashboard/onboarding?locked=1`, `/s/${sub}/onboarding`, `/s/${sub}/team-chat`, `/s/${sub}/team-chat?topic=x`, `/s/${sub}/media`, `/s/${sub}/media/`, `/s/${sub}/media?f=${sub}`, `/s/${sub}/media?archived=1`, `/api/library/upload`, "/account", `/s/other/contacts`])
      expect(onboardingLockAllows(ok, sub), ok).toBe(true);
    for (const no of [`/s/${sub}`, `/s/${sub}/`, `/s/${sub}/dashboard`, `/s/${sub}/dashboard/project`, `/s/${sub}/contacts`, `/s/${sub}/media/x`, `/s/${sub}/mediax`, `/s/${sub}/docs`, `/s/${sub}/docs/x`, `/s/${sub}/sheets`, `/s/${sub}/sheets/x`, `/s/${sub}/project-studio`, `/s/${sub}/profile`, `/s/${sub}/help`, `/s/${sub}/help/articles/x`, `/s/${sub}/dashboard/onboardingx`, `/s/${sub}/dashboard/contacts`, `/s/${sub}/team-chatx`])
      expect(onboardingLockAllows(no, sub), no).toBe(false);
    expect(onboardingLockHref(sub)).toBe(`/s/${sub}/dashboard/onboarding?locked=1`);
  });
});

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const can = (userId: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, ${key}) as ok`))[0]!.ok);
const hasModule = (userId: string, m: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.has_module(${subAccountId}::uuid, ${m}) as ok`))[0]!.ok);
const contactsSeen = (userId: string) => as(userId, async (tx) => Number((await tx.execute<{ n: number }>(sql`select count(*)::int as n from public.contacts where sub_account_id = ${subAccountId}::uuid`))[0]!.n));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("lock-owner@example.com");
  client = await t.createUser("lock-client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Lock Agency", slug: "lock-agency" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Locked Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding", "contacts"] });
  await t.admin.execute(sql`insert into public.contacts (agency_id, sub_account_id, first_name) values (${agencyId}::uuid, ${subAccountId}::uuid, 'Asha')`);
  // One optional step of the agency's own, so the submitted form alone completes onboarding here.
  await t.admin.execute(sql`
    insert into public.agency_delivery (agency_id, onboarding_steps)
    values (${agencyId}::uuid, '[{"key":"step_call","kind":"custom","name":"Book a call","required":false}]'::jsonb)
    on conflict (agency_id) do update set onboarding_steps = excluded.onboarding_steps`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("onboarding lock (database)", () => {
  it("is open by default, and only the agency's team can lock it", async () => {
    expect(await as(owner, (tx) => getOnboardingLock(tx, subAccountId))).toEqual({ lock: "open", completedAt: null, lockable: true });
    expect(await can(client, "contacts.view")).toBe(true);
    await expect(as(client, (tx) => setOnboardingLock(tx, subAccountId, "locked"))).rejects.toThrow(/only your agency's team/i);
    await expect(as(client, (tx) => setOnboardingLock(tx, subAccountId, "open"))).rejects.toThrow(/only your agency's team/i);
    // Not even by writing the column: the client can update the name and time zone only.
    await expect(as(client, (tx) => tx.execute(sql`update public.sub_accounts set onboarding_lock = 'locked' where id = ${subAccountId}::uuid`))).rejects.toThrow();
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "locked"));
    expect((await as(owner, (tx) => getOnboardingLock(tx, subAccountId)))!.lock).toBe("locked");
  });

  it("holds the client's own people to Client onboarding, never the team", async () => {
    expect(await can(client, "contacts.view")).toBe(false);
    expect(await hasModule(client, "contacts")).toBe(false);
    expect(await hasModule(client, "onboarding")).toBe(true);
    expect(await contactsSeen(client)).toBe(0);
    expect(await can(owner, "contacts.view")).toBe(true);
    expect(await contactsSeen(owner)).toBe(1);
    // The menu still knows what they'll have, so it can show it with a lock.
    const mine = await as(client, (tx) => getSubAccountAccess(tx, client, subAccountId));
    expect(mine).toMatchObject({ onboardingLock: "locked", onboardingLocked: true });
    expect(mine!.modules).toEqual(expect.arrayContaining(["onboarding", "contacts"]));
    expect(await as(owner, (tx) => getSubAccountAccess(tx, owner, subAccountId))).toMatchObject({ onboardingLock: "locked", onboardingLocked: false });
    // The client can still fill in the form.
    await as(client, (tx) => saveIntakeSection(tx, { agencyId, subAccountId, userId: client }, "contact", { firstName: "Asha" }));
  });

  it("opens once the form is submitted with every required step done, and alerts the team once", async () => {
    expect(await as(client, (tx) => completeOnboarding(tx, subAccountId))).toEqual({ complete: false, unlocked: false });
    // Asking the database directly doesn't skip the submit either.
    const direct = await as(client, async (tx) => (await tx.execute<{ r: object }>(sql`select app.complete_onboarding(${subAccountId}::uuid) as r`))[0]!.r);
    expect(direct).toEqual({ complete: false, unlocked: false });
    expect((await as(owner, (tx) => getOnboardingLock(tx, subAccountId)))!.lock).toBe("locked");

    await as(client, (tx) => submitIntake(tx, { agencyId, subAccountId, userId: client }));
    expect(await as(client, (tx) => completeOnboarding(tx, subAccountId))).toEqual({ complete: true, unlocked: true });
    const state = await as(owner, (tx) => getOnboardingLock(tx, subAccountId));
    expect(state).toMatchObject({ lock: "open", completedAt: expect.any(String) });
    expect(await can(client, "contacts.view")).toBe(true);
    expect(await contactsSeen(client)).toBe(1);

    const alerts = await t.admin.execute<{ user_id: string; kind: string; title: string; body: string; link: string }>(
      sql`select user_id, kind, title, body, link from public.team_notifications where sub_account_id = ${subAccountId}::uuid and kind = 'onboarding_complete'`,
    );
    expect(alerts).toEqual([{ user_id: owner, kind: "onboarding_complete", title: "Locked Clinic finished onboarding", body: expect.stringMatching(/app is now open/), link: `/s/${subAccountId}/dashboard/onboarding?view=responses` }]);
    // Again: nothing changes and no second alert.
    expect(await as(client, (tx) => completeOnboarding(tx, subAccountId))).toEqual({ complete: true, unlocked: false });
    expect(Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.team_notifications where sub_account_id = ${subAccountId}::uuid and kind = 'onboarding_complete'`))[0]!.n)).toBe(1);
  });

  it("can be locked again and opened by hand, through the account's settings too", async () => {
    await as(owner, (tx) => updateSubAccount(tx, subAccountId, { name: "Locked Clinic", timezone: "Asia/Kolkata", onboardingLock: "locked" }));
    expect(await can(client, "contacts.view")).toBe(false);
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "open"));
    expect(await can(client, "contacts.view")).toBe(true);
  });

  it("locks managed client accounts only, and a lock does nothing once the account is self-managed", async () => {
    const internal = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Our own" }));
    await t.admin.execute(sql`update public.sub_accounts set kind = 'internal' where id = ${internal}::uuid`);
    await expect(as(owner, (tx) => setOnboardingLock(tx, internal, "locked"))).rejects.toThrow(/only client accounts your agency manages/i);
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "locked"));
    await as(owner, (tx) => setSubAccountManagement(tx, subAccountId, "self"));
    expect(await can(client, "contacts.view")).toBe(true);
    expect(await as(client, (tx) => getSubAccountAccess(tx, client, subAccountId))).toMatchObject({ onboardingLocked: false });
    await expect(as(owner, (tx) => setOnboardingLock(tx, subAccountId, "locked"))).rejects.toThrow(/only client accounts your agency manages/i);
    await as(owner, (tx) => setSubAccountManagement(tx, subAccountId, "managed"));
    expect(await can(client, "contacts.view")).toBe(false);
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "open"));
  });

  it("holds My profile for people whose every account is locked; not the team, nor anyone with an open place", async () => {
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "locked"));
    expect(await as(client, (tx) => onboardingHoldFor(tx, client))).toBe(subAccountId);
    expect(await as(owner, (tx) => onboardingHoldFor(tx, owner))).toBeNull();
    // Also in an open account: My profile is theirs again.
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Open Clinic" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: other, agencyId, userId: client, role: "user", modules: ["contacts"] });
    expect(await as(client, (tx) => onboardingHoldFor(tx, client))).toBeNull();
    await as(owner, (tx) => setOnboardingLock(tx, other, "locked"));
    expect(await as(client, (tx) => onboardingHoldFor(tx, client))).toBe(subAccountId);
    // Opened: not held.
    await as(owner, (tx) => setOnboardingLock(tx, subAccountId, "open"));
    expect(await as(client, (tx) => onboardingHoldFor(tx, client))).toBeNull();
    await as(owner, (tx) => setOnboardingLock(tx, other, "open"));
    // Nowhere at all: nothing to hold.
    const nobody = await t.createUser("lock-nobody@example.com");
    expect(await as(nobody, (tx) => onboardingHoldFor(tx, nobody))).toBeNull();
  });
});
