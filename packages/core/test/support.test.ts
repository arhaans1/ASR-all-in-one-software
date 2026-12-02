import { agencyMembers, auditLog, contacts, impersonationSessions, platformAdmins, subAccountMembers, supportGrants, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  endImpersonation,
  extendSupportGrant,
  getSubAccountAccess,
  grantSupport,
  listAuditLog,
  listAllAgencies,
  listPlatformStaff,
  listSupportGrants,
  mySupportGrants,
  resolveImpersonation,
  revokeSupportGrant,
  setAgencySuperadminKey,
  startImpersonation,
} from "../src";

let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "member" | "platform" | "support", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const viewingAs = <T>(target: string, sessionId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: target, imp: sessionId }, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const contactCount = (userId: string) => as(userId, async (tx) => (await tx.select().from(contacts)).length);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "member", "platform", "support"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" },
    { agencyId, subAccountId: subA, userId: u.member, role: "user", modules: ["contacts"] },
  ]);
  await t.admin.insert(platformAdmins).values([{ userId: u.platform, role: "owner" }, { userId: u.support, role: "support" }]);
  await t.admin.insert(contacts).values([
    { agencyId, subAccountId: subA, firstName: "Asha" },
    { agencyId, subAccountId: subB, firstName: "Ravi" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("support grants", () => {
  it("platform staff without a grant can't read tenant data (not even the platform owner), but still see the agency list", async () => {
    for (const who of [u.support, u.platform]) {
      expect(await contactCount(who)).toBe(0);
      expect(await as(who, (tx) => getSubAccountAccess(tx, who, subA))).toBeNull();
    }
    expect((await as(u.support, (tx) => listAllAgencies(tx))).map((a) => a.name)).toEqual(["ASR"]);
    expect(await errorOf(as(u.owner, (tx) => listAllAgencies(tx)))).toMatch(/not allowed/);
  });

  it("an agency grant opens the whole agency; a client-account grant opens only that account", async () => {
    expect((await as(u.owner, (tx) => listPlatformStaff(tx, agencyId))).map((s) => s.role).sort()).toEqual(["owner", "support"]);
    const g = await as(u.owner, (tx) => grantSupport(tx, agencyId, { platformUserId: u.support, subAccountId: subA, hours: 2, reason: "Ticket 42" }));
    expect(await contactCount(u.support)).toBe(1);
    expect((await as(u.support, (tx) => getSubAccountAccess(tx, u.support, subA)))!.level).toBe("platform_admin");
    expect(await as(u.support, (tx) => getSubAccountAccess(tx, u.support, subB))).toBeNull();
    expect(await as(u.support, (tx) => mySupportGrants(tx))).toMatchObject([{ id: g, agency_name: "ASR", sub_account_name: "Smile Dental", reason: "Ticket 42" }]);

    // Revoking ends access on the very next request.
    await as(u.owner, (tx) => revokeSupportGrant(tx, g));
    expect(await contactCount(u.support)).toBe(0);
    expect(await errorOf(as(u.owner, (tx) => extendSupportGrant(tx, g, 2)))).toMatch(/revoked/);

    const whole = await as(u.staff, (tx) => grantSupport(tx, agencyId, { platformUserId: u.support, hours: 24 }));
    expect(await contactCount(u.support)).toBe(2);
    // Expiry: once the time passes, access is gone; extending brings it back.
    await t.admin.update(supportGrants).set({ createdAt: new Date(Date.now() - 7_200_000), expiresAt: new Date(Date.now() - 1000) }).where(eq(supportGrants.id, whole));
    expect(await contactCount(u.support)).toBe(0);
    expect(await as(u.support, (tx) => mySupportGrants(tx))).toEqual([]);
    await as(u.owner, (tx) => extendSupportGrant(tx, whole, 2));
    expect(await contactCount(u.support)).toBe(2);

    const list = await as(u.owner, (tx) => listSupportGrants(tx, agencyId));
    expect(list.map((g) => g.status).sort()).toEqual(["active", "revoked"]);
    await as(u.owner, (tx) => revokeSupportGrant(tx, whole));
    expect(await contactCount(u.support)).toBe(0);
  });

  it("only agency owners and admins grant, only to platform staff, for 1 hour to 30 days", async () => {
    expect(await errorOf(as(u.clientAdmin, (tx) => grantSupport(tx, agencyId, { platformUserId: u.support, hours: 2 })))).toMatch(/permission/);
    expect(await errorOf(as(u.owner, (tx) => grantSupport(tx, agencyId, { platformUserId: u.member, hours: 2 })))).toMatch(/platform team/);
    expect(await errorOf(as(u.owner, (tx) => grantSupport(tx, agencyId, { platformUserId: u.support, hours: 721 })))).toBeTruthy();
    expect(await errorOf(as(u.support, (tx) => grantSupport(tx, agencyId, { platformUserId: u.support, hours: 2 })))).toMatch(/permission/);
    expect(await errorOf(as(u.owner, (tx) => tx.insert(supportGrants).values({ agencyId, platformUserId: u.support, expiresAt: new Date(Date.now() + 1e6) })))).toMatch(/permission denied/i);
    // Client admins don't see the agency's grants.
    expect(await as(u.clientAdmin, (tx) => listSupportGrants(tx, agencyId))).toEqual([]);
  });
});

describe("log in as", () => {
  let session: string;

  it("needs users.impersonate, which only the platform owner can switch on for the agency", async () => {
    expect(await errorOf(as(u.owner, (tx) => startImpersonation(tx, subA, u.member)))).toMatch(/permission/);
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "users.impersonate", true));
    // Client admins don't get it by default; and nobody logs in as someone at or above their role.
    expect(await errorOf(as(u.clientAdmin, (tx) => startImpersonation(tx, subA, u.member)))).toMatch(/permission/);
    expect(await errorOf(as(u.staff, (tx) => startImpersonation(tx, subA, u.owner)))).toMatch(/team|below/);
    expect(await errorOf(as(u.owner, (tx) => startImpersonation(tx, subA, u.owner)))).toMatch(/can't log in as/);
    expect(await errorOf(as(u.owner, (tx) => startImpersonation(tx, subB, u.member)))).toMatch(/not on this account/);
    session = await as(u.owner, (tx) => startImpersonation(tx, subA, u.member, "Checking their view"));
    expect(await as(u.owner, (tx) => resolveImpersonation(tx, session))).toMatchObject({ targetUserId: u.member, subAccountId: subA, targetEmail: "member@example.com" });
    // Someone else can't use the session.
    expect(await as(u.staff, (tx) => resolveImpersonation(tx, session))).toBeNull();
  });

  it("while viewing, they can do only what the person can; every write records the real actor", async () => {
    const access = await viewingAs(u.member, session, (tx) => getSubAccountAccess(tx, u.member, subA));
    expect(access!.modules).toEqual(["contacts"]);
    expect(await viewingAs(u.member, session, (tx) => getSubAccountAccess(tx, u.member, subB))).toBeNull();
    const [c] = await viewingAs(u.member, session, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Added while viewing" }).returning());
    const [log] = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "contacts"), eq(auditLog.entityId, c!.id)));
    expect(log).toMatchObject({ actorUserId: u.member, impersonatorUserId: u.owner, action: "insert" });
    // A normal write by the person themselves has no impersonator.
    const [own] = await as(u.member, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Their own" }).returning());
    expect((await t.admin.select().from(auditLog).where(eq(auditLog.entityId, own!.id)))[0]!.impersonatorUserId).toBeNull();

    // The agency's audit log can be filtered to changes made while logged in as someone.
    const entries = await as(u.owner, (tx) => listAuditLog(tx, { agencyId }, { impersonatedOnly: true }));
    expect(entries.find((e) => e.entityId === c!.id)).toMatchObject({ actorName: "member", impersonatorName: "owner", summary: "added contact" });
    expect((await as(u.owner, (tx) => listAuditLog(tx, { agencyId }, { actorUserId: u.member, action: "insert" }))).length).toBeGreaterThanOrEqual(2);
  });

  it("a made-up, ended or expired session can't be used; start and end are logged", async () => {
    expect(await errorOf(viewingAs(u.member, "00000000-0000-4000-8000-000000000000", (tx) => tx.select().from(contacts)))).toMatch(/has ended/);
    expect(await as(u.owner, (tx) => endImpersonation(tx, session))).toBe(subA);
    expect(await errorOf(viewingAs(u.member, session, (tx) => tx.select().from(contacts)))).toMatch(/has ended/);
    expect(await as(u.owner, (tx) => resolveImpersonation(tx, session))).toBeNull();

    const again = await as(u.owner, (tx) => startImpersonation(tx, subA, u.member));
    await t.admin.update(impersonationSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(impersonationSessions.id, again));
    expect(await errorOf(viewingAs(u.member, again, (tx) => tx.select().from(contacts)))).toMatch(/has ended/);
    expect(await as(u.owner, (tx) => resolveImpersonation(tx, again))).toBeNull();
    expect((await t.admin.select().from(impersonationSessions).where(eq(impersonationSessions.id, again)))[0]!.endedReason).toBe("expired");

    const logs = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "impersonation_sessions"), eq(auditLog.entityId, session)));
    expect(logs.map((l) => l.action).sort()).toEqual(["insert", "update"]);
    expect(logs.every((l) => l.actorUserId === u.owner)).toBe(true);
    // Sessions are visible to the agency's managers and the impersonator, not to the person viewed.
    expect(await as(u.member, (tx) => tx.select().from(impersonationSessions))).toEqual([]);
    expect((await as(u.staff, (tx) => tx.select().from(impersonationSessions))).length).toBe(2);
  });

  it("switching the permission off ends a live session", async () => {
    const s = await as(u.owner, (tx) => startImpersonation(tx, subA, u.member));
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "users.impersonate", false));
    expect(await as(u.owner, (tx) => resolveImpersonation(tx, s))).toBeNull();
    expect(await errorOf(viewingAs(u.member, s, (tx) => tx.select().from(contacts)))).toMatch(/has ended/);
  });
});
