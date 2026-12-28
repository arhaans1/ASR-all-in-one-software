import { platformAdmins, subAccountMembers, supportGrants, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  acceptInvitation,
  adminCreateAgency,
  createAgency,
  createSubAccount,
  getAgencyAccess,
  getInvitation,
  getSubAccountAccess,
  inviteToAgency,
  inviteToSubAccount,
  listAgencyTeam,
  listAllAgencies,
  listPendingInvitations,
  listSubAccountTeam,
  removeAgencyMember,
  removeSubAccountMember,
  renewInvitation,
  revokeInvitation,
  setAgencyMemberRole,
  updateSubAccountMember,
  UserFacingError,
} from "../src";

let t: TestDb;
const u = {} as Record<"admin" | "owner" | "newOwner" | "staff" | "client" | "stranger", string>;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  u.admin = await t.createUser("admin@example.com");
  u.owner = await t.createUser("owner@example.com");
  u.newOwner = await t.createUser("new-owner@example.com");
  u.staff = await t.createUser("staff@example.com");
  u.client = await t.createUser("client@example.com");
  u.stranger = await t.createUser("stranger@example.com");
  await t.admin.insert(platformAdmins).values({ userId: u.admin });
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("client team", () => {
  it("invite → accept → appears in the team with only the chosen modules", async () => {
    const { token } = await as(u.owner, (tx) =>
      inviteToSubAccount(tx, { agencyId, subAccountId, userId: u.owner }, { email: "Client@Example.com", phone: "098450 11111", role: "user", modules: ["contacts"] }),
    );
    const pending = await as(u.owner, (tx) => listPendingInvitations(tx, { agencyId, subAccountId }));
    expect(pending).toEqual([expect.objectContaining({ email: "client@example.com", phone: "+919845011111", subAccountRole: "user", expired: false })]);

    const details = await as(u.client, (tx) => getInvitation(tx, token));
    expect(details).toMatchObject({ agencyName: "ASR", subAccountName: "Clinic", role: "user", roleName: null, status: "pending" });

    const dest = await as(u.client, (tx) => acceptInvitation(tx, token));
    expect(dest).toEqual({ agencyId, subAccountId });

    const team = await as(u.owner, (tx) => listSubAccountTeam(tx, subAccountId));
    expect(team).toEqual([expect.objectContaining({ email: "client@example.com", role: "user", modules: ["contacts"] })]);
    const access = await as(u.client, (tx) => getSubAccountAccess(tx, u.client, subAccountId));
    expect(access).toMatchObject({ level: "user", modules: ["contacts"] });
  });

  it("modules can be changed; admins get everything", async () => {
    await as(u.owner, (tx) => updateSubAccountMember(tx, subAccountId, u.client, { role: "user", modules: ["contacts", "opportunities"] }));
    let [m] = await as(u.owner, (tx) => listSubAccountTeam(tx, subAccountId));
    expect(m?.modules).toEqual(["contacts", "opportunities"]);
    await as(u.owner, (tx) => updateSubAccountMember(tx, subAccountId, u.client, { role: "admin", modules: ["contacts"] }));
    [m] = await as(u.owner, (tx) => listSubAccountTeam(tx, subAccountId));
    expect(m).toMatchObject({ role: "admin", modules: [] });
  });

  it("rejects unknown module names", async () => {
    await expect(
      as(u.owner, (tx) =>
        inviteToSubAccount(tx, { agencyId, subAccountId, userId: u.owner }, { email: "x@example.com", phone: testPhone(), role: "user", modules: ["hacking" as never] }),
      ),
    ).rejects.toThrow();
  });

  it("a plain user cannot change the team", async () => {
    await as(u.owner, (tx) => updateSubAccountMember(tx, subAccountId, u.client, { role: "user", modules: ["contacts"] }));
    await expect(as(u.client, (tx) => removeSubAccountMember(tx, subAccountId, u.owner, u.client))).rejects.toThrow(UserFacingError);
    await expect(
      as(u.client, (tx) =>
        inviteToSubAccount(tx, { agencyId, subAccountId, userId: u.client }, { email: "y@example.com", phone: testPhone(), role: "admin", modules: [] }),
      ),
    ).rejects.toThrow("permission");
  });

  it("nobody removes themselves, and the only admin stays until there's another", async () => {
    const second = await t.createUser("second-admin@example.com");
    await as(u.owner, (tx) => updateSubAccountMember(tx, subAccountId, u.client, { role: "admin", modules: [] }));
    await expect(as(u.client, (tx) => removeSubAccountMember(tx, subAccountId, u.client, u.client))).rejects.toThrow("yourself");
    await expect(as(u.owner, (tx) => removeSubAccountMember(tx, subAccountId, u.client, u.owner))).rejects.toThrow("only admin");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: second, role: "admin" });
    await as(u.client, (tx) => removeSubAccountMember(tx, subAccountId, second, u.client));
    await as(u.owner, (tx) => updateSubAccountMember(tx, subAccountId, u.client, { role: "user", modules: ["contacts"] }));
  });

  it("removing someone takes away their access", async () => {
    await as(u.owner, (tx) => removeSubAccountMember(tx, subAccountId, u.client, u.owner));
    expect(await as(u.client, (tx) => getSubAccountAccess(tx, u.client, subAccountId))).toBeNull();
  });
});

describe("invitation links", () => {
  it("need a phone number, and leave off one that's taken; renewing onto a taken one is refused with a plain message", async () => {
    const scope = { agencyId, userId: u.owner };
    const invite = (email: string, phone?: string) => as(u.owner, (tx) => inviteToAgency(tx, scope, { email, phone: phone as string, role: "staff" }));
    await expect(invite("p1@example.com")).rejects.toThrow(/Enter their phone number too/);
    await expect(invite("p1@example.com", "")).rejects.toThrow(/Enter their phone number too/);
    await expect(invite("p1@example.com", "12345")).rejects.toThrow(/10-digit/);
    const phone = testPhone();
    const { id } = await invite("p1@example.com", phone);
    // Someone else's number doesn't stop the invitation: it's left off (docs/ARCHITECTURE.md "Phone numbers on invitations").
    const { id: twin } = await invite("p2@example.com", phone);
    const phones = async () => Object.fromEntries((await as(u.owner, (tx) => listPendingInvitations(tx, { agencyId }))).map((i) => [i.email, i.phone]));
    expect(await phones()).toEqual({ "p1@example.com": phone, "p2@example.com": null });
    await t.admin.execute(sql`delete from invitations where id = ${twin}`);
    // Renewing keeps the number.
    await as(u.owner, (tx) => renewInvitation(tx, id));
    expect(await as(u.owner, (tx) => listPendingInvitations(tx, { agencyId }))).toEqual([expect.objectContaining({ id, email: "p1@example.com", phone })]);
    // An expired invitation whose number someone else took meanwhile isn't renewed.
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 hour' where id = ${id}`);
    const { id: other } = await invite("p2@example.com", phone);
    // Not a double full stop: the database's sentence is used as it is.
    await expect(as(u.owner, (tx) => renewInvitation(tx, id))).rejects.toThrow(/^This phone number is already on another pending invitation\.$/);
    await t.admin.execute(sql`delete from invitations where id in (${id}, ${other})`);
  });

  it("renewing gives a new link and kills the old one; revoking kills it too", async () => {
    const first = await as(u.owner, (tx) => inviteToAgency(tx, { agencyId, userId: u.owner }, { email: "staff@example.com", phone: testPhone(), role: "staff" }));
    const fresh = await as(u.owner, (tx) => renewInvitation(tx, first.id));
    await expect(as(u.staff, (tx) => acceptInvitation(tx, first.token))).rejects.toThrow("no longer valid");

    const wrongPerson = as(u.stranger, (tx) => acceptInvitation(tx, fresh));
    await expect(wrongPerson).rejects.toThrow("different email");

    await as(u.staff, (tx) => acceptInvitation(tx, fresh));
    const team = await as(u.owner, (tx) => listAgencyTeam(tx, agencyId));
    expect(team.map((m) => [m.email, m.role])).toEqual([
      ["owner@example.com", "owner"],
      ["staff@example.com", "staff"],
    ]);

    const other = await as(u.owner, (tx) => inviteToAgency(tx, { agencyId, userId: u.owner }, { email: "z@example.com", phone: testPhone(), role: "staff" }));
    await as(u.owner, (tx) => revokeInvitation(tx, other.id));
    expect(await as(u.owner, (tx) => listPendingInvitations(tx, { agencyId }))).toHaveLength(0);
  });

  it("staff can't invite to the agency team or change roles", async () => {
    await expect(
      as(u.staff, (tx) => inviteToAgency(tx, { agencyId, userId: u.staff }, { email: "q@example.com", phone: testPhone(), role: "owner" })),
    ).rejects.toThrow("permission");
    await expect(as(u.staff, (tx) => setAgencyMemberRole(tx, agencyId, u.staff, "owner"))).rejects.toThrow(UserFacingError);
  });

  it("the last owner can't be removed or demoted", async () => {
    await expect(as(u.owner, (tx) => removeAgencyMember(tx, agencyId, u.owner))).rejects.toThrow("at least one owner");
    await expect(as(u.owner, (tx) => setAgencyMemberRole(tx, agencyId, u.owner, "staff"))).rejects.toThrow("at least one owner");
  });
});

describe("super admin", () => {
  it("creates an agency, invites its owner, and sees every agency", async () => {
    const newAgency = await as(u.admin, (tx) => adminCreateAgency(tx, { name: "Partner Agency", slug: "partner" }));
    const { token } = await as(u.admin, (tx) =>
      inviteToAgency(tx, { agencyId: newAgency, userId: u.admin }, { email: "new-owner@example.com", phone: testPhone(), role: "owner" }),
    );
    await as(u.newOwner, (tx) => acceptInvitation(tx, token));
    expect(await as(u.newOwner, (tx) => getAgencyAccess(tx, u.newOwner, newAgency))).toMatchObject({ role: "owner" });

    const all = await as(u.admin, (tx) => listAllAgencies(tx));
    expect(all.map((a) => [a.name, a.subAccounts, a.members])).toEqual([
      ["ASR", 1, 2],
      ["Partner Agency", 0, 1],
    ]);
    await expect(as(u.owner, (tx) => listAllAgencies(tx))).rejects.toThrow(); // the platform list is for platform staff

    expect(await as(u.admin, (tx) => getAgencyAccess(tx, u.admin, agencyId))).toMatchObject({ role: "platform_admin" });
    // Tenant data needs a support grant from the agency (phase 5).
    expect(await as(u.admin, (tx) => getSubAccountAccess(tx, u.admin, subAccountId))).toBeNull();
    await t.admin.insert(supportGrants).values({ agencyId, platformUserId: u.admin, expiresAt: new Date(Date.now() + 3_600_000) });
    expect(await as(u.admin, (tx) => getSubAccountAccess(tx, u.admin, subAccountId))).toMatchObject({ level: "platform_admin" });
    expect(await as(u.stranger, (tx) => getAgencyAccess(tx, u.stranger, agencyId))).toBeNull();
  });
});
