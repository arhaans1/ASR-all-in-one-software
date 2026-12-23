import { agencyMembers, agencySuperadminKeys, membershipOverrides, memberships, permissions, platformAdmins, profiles, rolePermissions, roles, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, MODULES, PERMISSIONS, SUB_ACCOUNT_MODULES, SYSTEM_ROLES } from "../src";

let t: TestDb;
const u: Record<"ownerA" | "staffA" | "subAdmin" | "subUser" | "ownerB" | "customer" | "platform", string> = {} as never;
let agencyA: string;
let agencyB: string;
let subA1: string;
let subA2: string;
let subB1: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const can = (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
const hasModule = (userId: string, sub: string, mod: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.has_module(${sub}::uuid, ${mod}) as ok`))[0]!.ok);
const membershipOf = async (userId: string, sub: string | null) =>
  (await t.admin.select().from(memberships).where(and(eq(memberships.userId, userId), sub ? eq(memberships.subAccountId, sub) : isNull(memberships.subAccountId))))[0];

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ ownerA: 1, staffA: 1, subAdmin: 1, subUser: 1, ownerB: 1, customer: 1, platform: 1 }) as (keyof typeof u)[]) u[k] = await t.createUser(`${k}@example.com`);
  agencyA = await as(u.ownerA, (tx) => createAgency(tx, { name: "ASR Media Pro", slug: "asr" }));
  agencyB = await as(u.ownerB, (tx) => createAgency(tx, { name: "Other agency", slug: "other" }));
  subA1 = await as(u.ownerA, (tx) => createSubAccount(tx, { agencyId: agencyA, name: "Smile Dental" }));
  subA2 = await as(u.ownerA, (tx) => createSubAccount(tx, { agencyId: agencyA, name: "Fit Gym" }));
  subB1 = await as(u.ownerB, (tx) => createSubAccount(tx, { agencyId: agencyB, name: "B client" }));
  await t.admin.insert(agencyMembers).values({ agencyId: agencyA, userId: u.staffA, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agencyA, subAccountId: subA1, userId: u.subAdmin, role: "admin" },
    { agencyId: agencyA, subAccountId: subA1, userId: u.subUser, role: "user", modules: ["contacts", "calendars"] },
  ]);
  await t.admin.update(profiles).set({ kind: "customer" }).where(eq(profiles.id, u.customer));
  await t.admin.insert(platformAdmins).values({ userId: u.platform });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("catalog", () => {
  it("the database catalog and system roles match permissions-catalog.ts", async () => {
    const dbKeys = (await t.admin.select({ key: permissions.key, superadminOnly: permissions.superadminOnly, isSensitive: permissions.isSensitive }).from(permissions)).sort((a, b) => a.key.localeCompare(b.key));
    expect(dbKeys).toEqual(PERMISSIONS.map((p) => ({ key: p.key, superadminOnly: Boolean(p.superadminOnly), isSensitive: Boolean(p.sensitive) })).sort((a, b) => a.key.localeCompare(b.key)));
    for (const r of SYSTEM_ROLES) {
      const rows = await t.admin.select({ k: rolePermissions.permissionKey }).from(rolePermissions).innerJoin(roles, eq(roles.id, rolePermissions.roleId)).where(eq(roles.key, r.key));
      expect(rows.map((x) => x.k).sort(), r.key).toEqual([...r.permissions].sort());
    }
    // Every module the app's policies use has a ".view" key.
    for (const m of MODULES) expect(PERMISSIONS.some((p) => p.key === `${m.key}.view`), m.key).toBe(true);
  });

  it("the invite's modules and the permission groups have the same names, in the same order", () => {
    const others = ["dashboard", "media", "settings", "users"]; // Groups that aren't modules of their own.
    expect(Object.entries(SUB_ACCOUNT_MODULES).filter(([key]) => !others.includes(key))).toEqual(MODULES.map((m) => [m.key, m.label]));
  });
});

describe("memberships follow the existing team tables", () => {
  it("backfills agency owners, agency staff (as agency admins), sub-account admins and members with their modules", async () => {
    const roleKey = async (userId: string, sub: string | null) => {
      const m = await membershipOf(userId, sub);
      return m ? (await t.admin.select({ key: roles.key }).from(roles).where(eq(roles.id, m.roleId)))[0]!.key : null;
    };
    expect(await roleKey(u.ownerA, null)).toBe("agency_owner");
    expect(await roleKey(u.staffA, null)).toBe("agency_admin");
    expect(await roleKey(u.subAdmin, subA1)).toBe("sub_admin");
    expect(await roleKey(u.subUser, subA1)).toBe("sub_member");
    const overrides = await t.admin.select({ k: membershipOverrides.permissionKey }).from(membershipOverrides).where(eq(membershipOverrides.membershipId, (await membershipOf(u.subUser, subA1))!.id));
    expect(overrides.map((o) => o.k).sort()).toEqual(["calendars.book", "calendars.manage", "calendars.view", "contacts.create", "contacts.edit", "contacts.import", "contacts.view"]);
    expect(await membershipOf(u.customer, subA1)).toBeUndefined();
  });

  it("changing modules, roles or removing someone updates their membership; a custom role is kept", async () => {
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "payments"] }).where(eq(subAccountMembers.userId, u.subUser));
    expect(await can(u.subUser, subA1, "payments.view")).toBe(true);
    expect(await can(u.subUser, subA1, "calendars.view")).toBe(false);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "calendars"] }).where(eq(subAccountMembers.userId, u.subUser));

    // A custom role (phase 2 will set these from settings) survives a change to the legacy row.
    const [custom] = await t.admin.insert(roles).values({ level: "sub_account", agencyId: agencyA, name: "Front desk", isSystem: false }).returning();
    await t.admin.insert(rolePermissions).values([{ roleId: custom!.id, permissionKey: "dashboard.view" }, { roleId: custom!.id, permissionKey: "calendars.view" }]);
    await t.admin.update(memberships).set({ roleId: custom!.id }).where(eq(memberships.id, (await membershipOf(u.subAdmin, subA1))!.id));
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, u.subAdmin));
    expect((await membershipOf(u.subAdmin, subA1))!.roleId).toBe(custom!.id);
    expect(await can(u.subAdmin, subA1, "calendars.view")).toBe(true);
    expect(await can(u.subAdmin, subA1, "contacts.view")).toBe(false);
    await t.admin.update(memberships).set({ roleId: (await t.admin.select().from(roles).where(eq(roles.key, "sub_admin")))[0]!.id }).where(eq(memberships.id, (await membershipOf(u.subAdmin, subA1))!.id));

    // Promote and demote agency staff.
    await t.admin.update(agencyMembers).set({ role: "owner" }).where(eq(agencyMembers.userId, u.staffA));
    expect(await can(u.staffA, subA1, "settings.billing")).toBe(true);
    await t.admin.update(agencyMembers).set({ role: "staff" }).where(eq(agencyMembers.userId, u.staffA));
    expect(await can(u.staffA, subA1, "settings.billing")).toBe(false);

    // Removing someone removes their access.
    const extra = await t.createUser("temp@example.com");
    await t.admin.insert(subAccountMembers).values({ agencyId: agencyA, subAccountId: subA2, userId: extra, role: "admin" });
    expect(await can(extra, subA2, "contacts.view")).toBe(true);
    await t.admin.delete(subAccountMembers).where(eq(subAccountMembers.userId, extra));
    expect(await membershipOf(extra, subA2)).toBeUndefined();
    expect(await can(extra, subA2, "contacts.view")).toBe(false);
  });
});

describe("app.can", () => {
  it("dual-run: matches the existing has_module() for every team member, client account and module", async () => {
    const people = [u.ownerA, u.staffA, u.subAdmin, u.subUser, u.ownerB, u.customer];
    const mismatches: string[] = [];
    for (const who of people) {
      for (const sub of [subA1, subA2, subB1]) {
        for (const m of MODULES) {
          const [legacy, next] = await Promise.all([hasModule(who, sub, m.key), can(who, sub, `${m.key}.view`)]);
          if (legacy !== next) mismatches.push(`${who} ${sub} ${m.key}: has_module=${legacy} can=${next}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("granular keys need the module; sensitive keys stay off for members; deny overrides win", async () => {
    expect(await can(u.subUser, subA1, "contacts.create")).toBe(true);
    expect(await can(u.subUser, subA1, "contacts.delete")).toBe(false); // sensitive
    expect(await can(u.subUser, subA1, "contacts.export")).toBe(false);
    expect(await can(u.subUser, subA1, "payments.view")).toBe(false);
    expect(await can(u.subUser, subA2, "contacts.view")).toBe(false); // not their account
    expect(await can(u.subAdmin, subA1, "contacts.delete")).toBe(true);
    expect(await can(u.subAdmin, subA1, "settings.billing")).toBe(false); // owners only
    expect(await can(u.subAdmin, subA1, "nonsense.key")).toBe(false);

    const m = (await membershipOf(u.subAdmin, subA1))!;
    await t.admin.insert(membershipOverrides).values({ membershipId: m.id, permissionKey: "contacts.view", effect: "deny" });
    expect(await can(u.subAdmin, subA1, "contacts.view")).toBe(false);
    expect(await can(u.subAdmin, subA1, "contacts.edit")).toBe(false); // the module is closed
    await t.admin.delete(membershipOverrides).where(and(eq(membershipOverrides.membershipId, m.id), eq(membershipOverrides.permissionKey, "contacts.view")));
    expect(await can(u.subAdmin, subA1, "contacts.edit")).toBe(true);
  });

  it("super-admin-only keys do nothing until the platform owner switches them on for the agency", async () => {
    expect(await can(u.ownerA, subA1, "users.impersonate")).toBe(false);
    expect(await can(u.ownerA, subA1, "project_studio.generate")).toBe(false);
    await t.admin.insert(agencySuperadminKeys).values({ agencyId: agencyA, permissionKey: "users.impersonate", enabledBy: u.platform });
    expect(await can(u.ownerA, subA1, "users.impersonate")).toBe(true);
    expect(await can(u.subAdmin, subA1, "users.impersonate")).toBe(false); // client roles don't include it
    // Once on for the agency, it can be given to one person.
    await t.admin.insert(membershipOverrides).values({ membershipId: (await membershipOf(u.subAdmin, subA1))!.id, permissionKey: "users.impersonate", effect: "allow" });
    expect(await can(u.subAdmin, subA1, "users.impersonate")).toBe(true);
    // An override can't switch on a key the platform hasn't enabled.
    await t.admin.insert(membershipOverrides).values({ membershipId: (await membershipOf(u.subAdmin, subA1))!.id, permissionKey: "project_studio.generate", effect: "allow" });
    expect(await can(u.subAdmin, subA1, "project_studio.generate")).toBe(false);
  });

  it("agency keys, isolation between agencies, customers, platform staff and visitors", async () => {
    const canAgency = (userId: string, agency: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can_agency(${agency}::uuid, ${key}) as ok`))[0]!.ok);
    expect(await canAgency(u.ownerA, agencyA, "billing.manage")).toBe(true);
    expect(await canAgency(u.staffA, agencyA, "billing.manage")).toBe(false);
    expect(await canAgency(u.staffA, agencyA, "sub_accounts.create")).toBe(true);
    expect(await canAgency(u.subAdmin, agencyA, "sub_accounts.view")).toBe(false);
    expect(await canAgency(u.ownerB, agencyA, "sub_accounts.view")).toBe(false);
    // The second agency sees nothing of the first, and the reverse.
    for (const m of MODULES) {
      expect(await can(u.ownerB, subA1, `${m.key}.view`)).toBe(false);
      expect(await can(u.ownerA, subB1, `${m.key}.view`)).toBe(false);
    }
    expect(await as(u.ownerB, (tx) => tx.select().from(memberships).where(eq(memberships.agencyId, agencyA)))).toEqual([]);
    // End customers have no memberships: everything fails closed.
    expect(await can(u.customer, subA1, "dashboard.view")).toBe(false);
    // Platform staff get no tenant access from app.can (support grants come in phase 5).
    expect(await can(u.platform, subA1, "contacts.view")).toBe(false);
    // Visitors can't call it at all.
    const anon = await withAnon(t.admin, (tx) => tx.execute(sql`select app.can(${subA1}::uuid, 'contacts.view')`)).catch((e: { cause?: { code?: string } }) => e.cause?.code);
    expect(anon).toBe("42501");
  });

  it("people can't change their own role or memberships directly", async () => {
    const m = (await membershipOf(u.subUser, subA1))!;
    const owner = (await t.admin.select().from(roles).where(eq(roles.key, "sub_owner")))[0]!;
    const err = await as(u.subUser, (tx) => tx.update(memberships).set({ roleId: owner.id }).where(eq(memberships.id, m.id))).catch((e: { cause?: { code?: string } }) => e.cause?.code);
    expect(err).toBe("42501");
    const err2 = await as(u.subUser, (tx) => tx.insert(membershipOverrides).values({ membershipId: m.id, permissionKey: "payments.view", effect: "allow" })).catch((e: { cause?: { code?: string } }) => e.cause?.code);
    expect(err2).toBe("42501");
    // They can read their own membership.
    expect(await as(u.subUser, (tx) => tx.select({ id: memberships.id }).from(memberships))).toEqual([{ id: m.id }]);
  });
});

describe("data scope", () => {
  it("all sees every record; assigned only the user's own; nobody outside the account sees anything", async () => {
    const inScope = (userId: string, owner: string | null) =>
      as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.in_scope(${subA1}::uuid, 'contacts', ${owner}::uuid) as ok`))[0]!.ok);
    expect(await inScope(u.subUser, u.subAdmin)).toBe(true);
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(eq(memberships.id, (await membershipOf(u.subUser, subA1))!.id));
    expect(await inScope(u.subUser, u.subUser)).toBe(true);
    expect(await inScope(u.subUser, u.subAdmin)).toBe(false);
    expect(await inScope(u.subUser, null)).toBe(false);
    // Admins can be scoped too.
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(eq(memberships.id, (await membershipOf(u.subAdmin, subA1))!.id));
    expect(await inScope(u.subAdmin, u.subUser)).toBe(false);
    expect(await inScope(u.ownerB, u.ownerB)).toBe(false);
    // "team" fails closed until teams exist.
    await t.admin.update(memberships).set({ dataScope: "team" }).where(eq(memberships.id, (await membershipOf(u.subUser, subA1))!.id));
    expect(await inScope(u.subUser, u.subAdmin)).toBe(false);
  });
});
