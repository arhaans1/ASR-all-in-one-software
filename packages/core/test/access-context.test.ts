import { agencies, agencyMembers, memberships, platformAdmins, roles, subAccountMembers, subAccounts, supportGrants, userPreferences, withUser, type UserTx } from "@asr/db";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getAgencyAccess, getMyProfile, getPreferences, getSubAccountAccess, getWorkspaces, isPlatformAdmin, isPlatformOwner, loadShellData, MODULES, type Workspaces } from "../src";

// The access helpers now load in one query each (faster page loads). These are the previous, query-by-query
// versions, kept here to prove the new ones return exactly the same thing for every kind of person and place.
async function legacySubAccountAccess(tx: UserTx, userId: string, subAccountId: string) {
  const [row] = await tx
    .select({ id: subAccounts.id, name: subAccounts.name, timezone: subAccounts.timezone, kind: subAccounts.kind, management: subAccounts.management, billingPausedAt: subAccounts.billingPausedAt, billingPauseReason: subAccounts.billingPauseReason, agencyId: agencies.id, agencyName: agencies.name, branding: agencies.branding })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(and(eq(subAccounts.id, subAccountId), isNull(subAccounts.deletedAt), isNull(agencies.deletedAt)));
  if (!row) return null;
  const mine = await tx
    .select({ subAccountId: memberships.subAccountId, roleKey: roles.key, roleName: roles.name, roleLevel: roles.level })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), eq(memberships.agencyId, row.agencyId), eq(memberships.status, "active")));
  const agencyWide = mine.find((m) => m.subAccountId === null);
  const here = mine.find((m) => m.subAccountId === subAccountId);
  const permissions = (await tx.execute<{ key: string }>(sql`select app.my_permissions(${subAccountId}::uuid) as key`)).map((r) => r.key);
  const features = Object.fromEntries((await tx.execute<{ feature_key: string; state: string }>(sql`select * from app.sub_account_feature_states(${subAccountId}::uuid)`)).map((r) => [r.feature_key, r.state]));
  const manage = permissions.includes("settings.edit");
  let level: string;
  if (agencyWide) level = agencyWide.roleKey === "agency_owner" ? "agency_owner" : manage ? "agency_staff" : "user";
  else if ((await tx.execute<{ ok: boolean }>(sql`select app.platform_sub_access(${subAccountId}::uuid) as ok`))[0]?.ok) level = "platform_admin";
  else if (here) level = manage ? "admin" : "user";
  else return null;
  return {
    subAccount: { id: row.id, name: row.name, timezone: row.timezone, kind: row.kind, management: row.management },
    agency: { id: row.agencyId, name: row.agencyName, branding: row.branding },
    level,
    modules: MODULES.filter((m) => (level === "platform_admin" ? features[m.key] !== "hidden" && features[m.key] !== "locked" : permissions.includes(`${m.key}.view`))).map((m) => m.key),
    permissions,
    features,
    billing: { pausedAt: row.billingPausedAt, reason: row.billingPauseReason },
    // Added with 0463 (ASR's billing of the agency); none of these agencies is paused.
    agencyBilling: { paused: false, pausedAt: null },
    agencyMember: agencyWide !== undefined,
    // Added with 1469 (the agency's team assigned to some clients works with them in the Client Hub).
    agencyTeam: agencyWide !== undefined || here?.roleLevel === "agency",
    roleNames: { agency: agencyWide?.roleName ?? null, account: here?.roleName ?? null },
    // Added with 1207 (onboarding lock); none of these accounts is locked.
    onboardingLock: "open",
    onboardingLocked: false,
    menuLinks: (await tx.execute<{ id: string; label: string; url: string; open_in: string }>(sql`select id, label, url, open_in from public.agency_menu_links where agency_id = ${row.agencyId} and (sub_account_ids is null or ${subAccountId}::uuid = any(sub_account_ids)) order by position, created_at`)).map((l) => ({ id: l.id, label: l.label, url: l.url, openIn: l.open_in })),
  };
}

async function legacyAgencyAccess(tx: UserTx, userId: string, agencyId: string) {
  const [agency] = await tx.select({ id: agencies.id, name: agencies.name, slug: agencies.slug, branding: agencies.branding }).from(agencies).where(and(eq(agencies.id, agencyId), isNull(agencies.deletedAt)));
  if (!agency) return null;
  const [member] = await tx
    .select({ roleKey: roles.key, roleName: roles.name })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.agencyId, agencyId), eq(memberships.userId, userId), isNull(memberships.subAccountId), eq(memberships.status, "active")));
  const permissions = (await tx.execute<{ key: string }>(sql`select p.key from public.permissions p where p.level = 'agency' and app.can_agency(${agencyId}::uuid, p.key) order by p.key`)).map((r) => r.key);
  if (member) return { agency, role: member.roleKey === "agency_owner" ? "owner" : "staff", permissions, roleName: member.roleName };
  if (await isPlatformAdmin(tx)) return { agency, role: "platform_admin", permissions, roleName: null };
  return null;
}

async function legacyWorkspaces(tx: UserTx, userId: string): Promise<Workspaces> {
  const myAgencies = await tx
    .select({ id: agencies.id, name: agencies.name, slug: agencies.slug, roleKey: roles.key })
    .from(memberships)
    .innerJoin(agencies, eq(agencies.id, memberships.agencyId))
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), isNull(memberships.subAccountId), eq(memberships.status, "active"), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name));
  const subs = await tx
    .select({ id: subAccounts.id, name: subAccounts.name, agencyId: subAccounts.agencyId, agencyName: agencies.name, line: sql<string | null>`nullif(btrim(${subAccounts.businessAddress}), '')` })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(and(isNull(subAccounts.deletedAt), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name), asc(subAccounts.name));
  const visits = await tx
    .select({ id: agencies.id, name: agencies.name, slug: agencies.slug, expiresAt: supportGrants.expiresAt })
    .from(supportGrants)
    .innerJoin(agencies, eq(agencies.id, supportGrants.agencyId))
    .where(and(eq(supportGrants.platformUserId, userId), isNull(supportGrants.subAccountId), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, sql`now()`), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name));
  const list: Workspaces["agencies"] = myAgencies.map(({ roleKey, ...a }) => ({ ...a, role: roleKey === "agency_owner" ? ("owner" as const) : ("staff" as const) }));
  for (const v of visits) {
    const seen = list.find((a) => a.id === v.id);
    if (!seen) list.push({ id: v.id, name: v.name, slug: v.slug, role: "support", visitEndsAt: v.expiresAt });
  }
  return { agencies: list, subAccounts: subs };
}

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "clientAdmin" | "clientUser" | "admin" | "visitor" | "outsider" | "freeOwner", string>;
const ids = {} as Record<"agency" | "sub" | "paused" | "scheduled" | "freeAgency" | "freeSub" | "other", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, staff: 1, clientAdmin: 1, clientUser: 1, admin: 1, visitor: 1, outsider: 1, freeOwner: 1 }) as (keyof typeof u)[]) u[k] = await t.createUser(`${k}@example.com`);
  await t.admin.insert(platformAdmins).values([{ userId: u.admin }, { userId: u.visitor }]);
  ids.agency = await as(u.owner, (tx) => createAgency(tx, { name: "Zeta Studio", slug: "zeta" }));
  ids.sub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId: ids.agency, name: "Bakery" }));
  ids.paused = await as(u.owner, (tx) => createSubAccount(tx, { agencyId: ids.agency, name: "Arcade" }));
  ids.scheduled = await as(u.owner, (tx) => createSubAccount(tx, { agencyId: ids.agency, name: "Cafe" }));
  await t.admin.update(subAccounts).set({ billingPausedAt: new Date(Date.now() - 86_400_000), billingPauseReason: "payment_failed" }).where(eq(subAccounts.id, ids.paused));
  await t.admin.update(subAccounts).set({ billingPausedAt: new Date(Date.now() + 3 * 86_400_000), billingPauseReason: "payment_failed" }).where(eq(subAccounts.id, ids.scheduled));
  await t.admin.update(agencies).set({ branding: { primaryColor: "#123456", logoUrl: "https://example.com/l.png" } }).where(eq(agencies.id, ids.agency));
  await t.admin.insert(agencyMembers).values({ agencyId: ids.agency, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: ids.sub, agencyId: ids.agency, userId: u.clientAdmin, role: "admin" },
    { subAccountId: ids.sub, agencyId: ids.agency, userId: u.clientUser, role: "user", modules: ["contacts", "opportunities"] },
    { subAccountId: ids.paused, agencyId: ids.agency, userId: u.clientUser, role: "user", modules: ["contacts"] },
    { subAccountId: ids.scheduled, agencyId: ids.agency, userId: u.clientAdmin, role: "admin" },
  ]);
  // A free-plan agency, where the plan locks features.
  ids.freeAgency = await as(u.freeOwner, (tx) => createAgency(tx, { name: "Alpha Agency", slug: "alpha" }));
  ids.freeSub = await as(u.freeOwner, (tx) => createSubAccount(tx, { agencyId: ids.freeAgency, name: "Dentist" }));
  await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, ids.freeAgency));
  ids.other = await as(u.outsider, (tx) => createAgency(tx, { name: "Other", slug: "other-x" }));
  // A platform admin visiting the whole Zeta agency, and another with no grant.
  await t.admin.insert(supportGrants).values({ agencyId: ids.agency, platformUserId: u.visitor, expiresAt: new Date(Date.now() + 3_600_000) });
  await t.admin.insert(userPreferences).values({ userId: u.owner, prefs: { theme: "dark" } });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("one-query access helpers match the previous query-by-query ones", () => {
  it("sub-account access for every person and place", async () => {
    let compared = 0;
    for (const who of Object.values(u)) {
      for (const sub of [ids.sub, ids.paused, ids.scheduled, ids.freeSub, "00000000-0000-4000-8000-000000000000"]) {
        const [now, before] = await Promise.all([as(who, (tx) => getSubAccountAccess(tx, who, sub)), as(who, (tx) => legacySubAccountAccess(tx, who, sub))]);
        expect(now).toEqual(before);
        if (now) compared++;
      }
    }
    expect(compared).toBeGreaterThan(10); // most combinations open something
  });

  it("agency access for every person and agency", async () => {
    for (const who of Object.values(u)) {
      for (const ag of [ids.agency, ids.freeAgency, ids.other]) {
        expect(await as(who, (tx) => getAgencyAccess(tx, who, ag))).toEqual(await as(who, (tx) => legacyAgencyAccess(tx, who, ag)));
      }
    }
  });

  it("workspaces and the app shell's data", async () => {
    for (const who of Object.values(u)) {
      const before = await as(who, (tx) => legacyWorkspaces(tx, who));
      expect(await as(who, (tx) => getWorkspaces(tx, who))).toEqual(before);
      expect(await as(who, (tx) => loadShellData(tx, who))).toEqual({
        workspaces: before,
        superAdmin: await as(who, (tx) => isPlatformAdmin(tx)),
        platformOwner: await as(who, (tx) => isPlatformOwner(tx)),
        profile: await as(who, (tx) => getMyProfile(tx, who)),
        prefs: await as(who, (tx) => getPreferences(tx, who)),
      });
    }
    expect((await as(u.visitor, (tx) => getWorkspaces(tx, u.visitor))).agencies).toEqual([expect.objectContaining({ id: ids.agency, role: "support", visitEndsAt: expect.any(Date) })]);
    expect((await as(u.owner, (tx) => loadShellData(tx, u.owner))).prefs).toEqual({ theme: "dark" });
  });
});
