import { agencyMembers, platformAdmins, profiles, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  acceptSuperAdminInvite,
  addSuperAdmin,
  cancelSuperAdminInvite,
  createAgency,
  getSuperAdminInvite,
  invitationSignInPhone,
  listAgencyTeam,
  listSuperAdminInvites,
  listSuperAdmins,
  myLoginPhone,
  removeAgencyMember,
  removeSuperAdmin,
  renewSuperAdminInvite,
  setAgencyMemberName,
  setAgencyMemberRole,
  setSupportStaff,
} from "../src";

let t: TestDb;
const u = {} as Record<"root" | "second" | "helper" | "stranger" | "owner" | "staff", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  u.root = await t.createUser("root@example.com");
  u.second = await t.createUser("second@example.com");
  u.helper = await t.createUser("helper@example.com");
  u.stranger = await t.createUser("stranger@example.com");
  u.owner = await t.createUser("owner@example.com");
  u.staff = await t.createUser("staff@example.com");
  await t.admin.insert(platformAdmins).values({ userId: u.root, role: "owner" });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("super admins", () => {
  it("only super admins list, add and remove them", async () => {
    await expect(as(u.stranger, (tx) => listSuperAdmins(tx))).rejects.toThrow("Only super admins");
    await expect(as(u.stranger, (tx) => addSuperAdmin(tx, "second@example.com", testPhone()))).rejects.toThrow("Only super admins");
    // Support staff aren't super admins either.
    await as(u.root, (tx) => setSupportStaff(tx, "helper@example.com", "admin"));
    await expect(as(u.helper, (tx) => listSuperAdmins(tx))).rejects.toThrow("Only super admins");
    await expect(as(u.helper, (tx) => removeSuperAdmin(tx, u.root))).rejects.toThrow("Only super admins");
  });

  it("someone with an account is added straight away (support staff are promoted)", async () => {
    expect(await as(u.root, (tx) => addSuperAdmin(tx, " Second@Example.com ", testPhone()))).toEqual({ status: "added", userId: u.second });
    expect(await as(u.root, (tx) => addSuperAdmin(tx, "helper@example.com", testPhone()))).toEqual({ status: "added", userId: u.helper });
    await expect(as(u.root, (tx) => addSuperAdmin(tx, "second@example.com", testPhone()))).rejects.toThrow("already a super admin");
    await expect(as(u.root, (tx) => addSuperAdmin(tx, "not an email", testPhone()))).rejects.toThrow("valid email");
    const list = await as(u.second, (tx) => listSuperAdmins(tx));
    expect(list.map((a) => a.email).sort()).toEqual(["helper@example.com", "root@example.com", "second@example.com"]);
    // They accepted nothing, so the number is only on their profile: it signs them in once they confirm it themselves.
    expect(await as(u.second, (tx) => myLoginPhone(tx))).toBeNull();
    const [prefs] = await t.admin.execute<{ phone: string | null }>(sql`select prefs ->> 'phone' as phone from user_preferences where user_id = ${u.second}`);
    expect(prefs?.phone).toMatch(/^\+9198/);
    // The new one can now do what super admins do.
    await as(u.helper, (tx) => removeSuperAdmin(tx, u.helper));
    expect((await as(u.root, (tx) => listSuperAdmins(tx))).map((a) => a.userId)).not.toContain(u.helper);
  });

  it("someone without an account gets an invitation, accepted only with that email", async () => {
    await expect(as(u.root, (tx) => addSuperAdmin(tx, "new.admin@example.com", ""))).rejects.toThrow(/Enter their phone number too/);
    const r = await as(u.root, (tx) => addSuperAdmin(tx, "new.admin@example.com", "98450 22222"));
    expect(r.status).toBe("invited");
    if (r.status !== "invited") return;
    const [row] = await t.admin.execute<{ token_hash: string }>(sql`select token_hash from platform_admin_invites where id = ${r.inviteId}`);
    expect(row!.token_hash).not.toBe(r.token); // only the hash is kept
    expect((await as(u.root, (tx) => listSuperAdminInvites(tx))).map((i) => i.email)).toEqual(["new.admin@example.com"]);
    await expect(as(u.stranger, (tx) => listSuperAdminInvites(tx))).rejects.toThrow("Only super admins");

    expect((await as(u.root, (tx) => listSuperAdminInvites(tx)))[0]!.phone).toBe("+919845022222");
    await expect(as(u.root, (tx) => addSuperAdmin(tx, "other.admin@example.com", "+919845022222"))).rejects.toThrow("already on another pending invitation");

    // A new link replaces the old one, and keeps the phone.
    const renewed = await as(u.root, (tx) => renewSuperAdminInvite(tx, r.inviteId));
    expect(renewed.email).toBe("new.admin@example.com");
    expect((await as(u.root, (tx) => listSuperAdminInvites(tx)))[0]!.phone).toBe("+919845022222");
    expect(await as(u.stranger, (tx) => getSuperAdminInvite(tx, r.token))).toBeNull();
    expect(await as(u.stranger, (tx) => getSuperAdminInvite(tx, renewed.token))).toMatchObject({ email: "new.admin@example.com", status: "pending" });

    // Someone else can't accept it; the invited person can, once.
    await expect(as(u.stranger, (tx) => acceptSuperAdminInvite(tx, renewed.token))).rejects.toThrow("different email");
    const invited = await t.createUser("new.admin@example.com");
    expect(await as(invited, (tx) => invitationSignInPhone(tx, { kind: "super_admin", token: renewed.token }))).toBe("+919845022222");
    await as(invited, (tx) => acceptSuperAdminInvite(tx, renewed.token));
    expect((await as(invited, (tx) => myLoginPhone(tx)))?.phone).toBe("+919845022222");
    expect((await as(invited, (tx) => listSuperAdmins(tx))).map((a) => a.userId)).toContain(invited);
    await expect(as(invited, (tx) => acceptSuperAdminInvite(tx, renewed.token))).rejects.toThrow("already been used");
    expect(await as(u.root, (tx) => listSuperAdminInvites(tx))).toEqual([]);
    await as(u.root, (tx) => removeSuperAdmin(tx, invited));
  });

  it("cancelled invitations stop working", async () => {
    const r = await as(u.root, (tx) => addSuperAdmin(tx, "later@example.com", testPhone()));
    if (r.status !== "invited") throw new Error("expected an invitation");
    await as(u.root, (tx) => cancelSuperAdminInvite(tx, r.inviteId));
    const later = await t.createUser("later@example.com");
    await expect(as(later, (tx) => acceptSuperAdminInvite(tx, r.token))).rejects.toThrow("cancelled");
    await expect(as(u.root, (tx) => cancelSuperAdminInvite(tx, r.inviteId))).rejects.toThrow("isn't open");
  });

  it("the last super admin can't be removed or demoted", async () => {
    await as(u.root, (tx) => removeSuperAdmin(tx, u.second));
    await expect(as(u.root, (tx) => removeSuperAdmin(tx, u.root))).rejects.toThrow("at least one super admin");
    // Not even with a direct write.
    await expect(t.admin.update(platformAdmins).set({ role: "admin" }).where(eq(platformAdmins.userId, u.root))).rejects.toThrow();
    await expect(t.admin.delete(platformAdmins).where(eq(platformAdmins.userId, u.root))).rejects.toThrow();
    // With a second one in place, the first can leave.
    await as(u.root, (tx) => addSuperAdmin(tx, "second@example.com", testPhone()));
    await as(u.root, (tx) => removeSuperAdmin(tx, u.root));
    expect((await as(u.second, (tx) => listSuperAdmins(tx))).map((a) => a.userId)).toEqual([u.second]);
    await expect(as(u.second, (tx) => removeSuperAdmin(tx, u.root))).rejects.toThrow("aren't a super admin");
  });
});

describe("agency team editing", () => {
  let agencyId: string;
  beforeAll(async () => {
    agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Team Co", slug: "team-co" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  });

  it("owners rename people on their team; no one else can, and only for their own team", async () => {
    await as(u.owner, (tx) => setAgencyMemberName(tx, agencyId, u.staff, "  Priya Shah "));
    expect((await as(u.owner, (tx) => listAgencyTeam(tx, agencyId))).find((m) => m.userId === u.staff)?.name).toBe("Priya Shah");
    await expect(as(u.staff, (tx) => setAgencyMemberName(tx, agencyId, u.owner, "Boss"))).rejects.toThrow("Only agency owners");
    await expect(as(u.owner, (tx) => setAgencyMemberName(tx, agencyId, u.stranger, "Someone"))).rejects.toThrow("isn't on this agency");
    await expect(as(u.owner, (tx) => setAgencyMemberName(tx, agencyId, u.staff, "   "))).rejects.toThrow("Enter a name");
  });

  it("the last owner can't be removed or demoted", async () => {
    await expect(as(u.owner, (tx) => setAgencyMemberRole(tx, agencyId, u.owner, "staff"))).rejects.toThrow("at least one owner");
    await expect(as(u.owner, (tx) => removeAgencyMember(tx, agencyId, u.owner))).rejects.toThrow("at least one owner");
    await as(u.owner, (tx) => setAgencyMemberRole(tx, agencyId, u.staff, "owner"));
    await as(u.owner, (tx) => setAgencyMemberRole(tx, agencyId, u.owner, "staff"));
    expect((await as(u.staff, (tx) => listAgencyTeam(tx, agencyId))).map((m) => [m.userId, m.role])).toEqual(
      expect.arrayContaining([[u.owner, "staff"], [u.staff, "owner"]]),
    );
  });

  it("a confirmed sign-in email change shows on the profile", async () => {
    await t.admin.execute(sql`update auth.users set email = 'priya.new@example.com' where id = ${u.staff}`);
    const [p] = await t.admin.select({ email: profiles.email }).from(profiles).where(eq(profiles.id, u.staff));
    expect(p!.email).toBe("priya.new@example.com");
  });
});
