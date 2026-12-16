import { createHash, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { agencies, agencyMembers, invitations, platformAdmins, roles, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

let t: TestDb;
const u = {} as Record<"admin" | "owner" | "staff" | "invitee" | "other" | "clientAdmin" | "clientUser", string>;
let agencyId: string;
let otherAgencyId: string;
let subId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000);

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

/** Creates an invitation as `by` and returns its secret token. */
async function invite(
  by: string,
  values: Partial<typeof invitations.$inferInsert> & { email: string },
  expiresAt = inDays(7),
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await as(by, (tx) =>
    tx.insert(invitations).values({ agencyId, invitedBy: by, tokenHash: hash(token), expiresAt, ...values }),
  );
  return token;
}

const accept = (userId: string, token: string) =>
  as(userId, (tx) => tx.execute(sql`select app.accept_invitation(${token}) as r`));

beforeAll(async () => {
  t = await createTestDb();
  u.admin = await t.createUser("admin@example.com");
  u.owner = await t.createUser("owner@example.com");
  u.staff = await t.createUser("staff@example.com");
  u.invitee = await t.createUser("Invitee@Example.com");
  u.other = await t.createUser("other@example.com");
  u.clientAdmin = await t.createUser("client-admin@example.com");
  u.clientUser = await t.createUser("client-user@example.com");
  await t.admin.insert(platformAdmins).values({ userId: u.admin });

  agencyId = await as(u.owner, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`);
    return r[0]!.id;
  });
  otherAgencyId = await as(u.other, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`select app.create_agency('Other', 'other-agency') as id`);
    return r[0]!.id;
  });
  subId = await as(u.owner, async (tx) => {
    const [row] = await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning();
    return row!.id;
  });
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subId, userId: u.clientAdmin, role: "admin" },
    { agencyId, subAccountId: subId, userId: u.clientUser, role: "user", modules: ["contacts"] },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("platform admin", () => {
  it("sees every agency, but its client accounts only with a support grant (phase 5)", async () => {
    const seen = await as(u.admin, (tx) => tx.select({ id: agencies.id }).from(agencies));
    expect(seen.map((r) => r.id).sort()).toEqual([agencyId, otherAgencyId].sort());
    expect(await as(u.admin, (tx) => tx.select().from(subAccounts))).toHaveLength(0);
    const { supportGrants } = await import("../src/schema");
    const [g] = await t.admin.insert(supportGrants).values({ agencyId, platformUserId: u.admin, expiresAt: new Date(Date.now() + 3_600_000) }).returning();
    expect(await as(u.admin, (tx) => tx.select().from(subAccounts))).toHaveLength(1);
    await t.admin.delete(supportGrants).where(eq(supportGrants.id, g!.id));
  });

  it("can create an agency without joining it", async () => {
    const id = await as(u.admin, async (tx) => {
      const r = await tx.execute<{ id: string }>(sql`select app.admin_create_agency('New Co', 'new-co') as id`);
      return r[0]!.id;
    });
    const members = await t.admin.select().from(agencyMembers).where(eq(agencyMembers.agencyId, id));
    expect(members).toHaveLength(0);
  });

  it("is the only one who can use admin_create_agency or see the admin list", async () => {
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.admin_create_agency('X', 'xx-co')`)))).toBe("42501");
    expect(await as(u.owner, (tx) => tx.select().from(platformAdmins))).toHaveLength(0);
    expect(await pgError(as(u.admin, (tx) => tx.insert(platformAdmins).values({ userId: u.owner })))).toBe("42501");
  });
});

describe("who can invite", () => {
  it("agency owners can invite to the agency team; staff cannot", async () => {
    await invite(u.owner, { email: "a@example.com", agencyRole: "staff" });
    expect(await pgError(invite(u.staff, { email: "b@example.com", agencyRole: "staff" }))).toBe("42501");
  });

  it("sub-account admins can invite to their client team, but not to the agency", async () => {
    await invite(u.clientAdmin, { email: "c@example.com", subAccountId: subId, subAccountRole: "user", modules: ["contacts"] });
    expect(await pgError(invite(u.clientAdmin, { email: "d@example.com", agencyRole: "owner" }))).toBe("42501");
  });

  it("plain sub-account users and other agencies cannot invite", async () => {
    expect(
      await pgError(invite(u.clientUser, { email: "e@example.com", subAccountId: subId, subAccountRole: "admin" })),
    ).toBe("42501");
    expect(await pgError(invite(u.other, { email: "f@example.com", agencyRole: "owner" }))).toBe("42501");
  });

  it("invitations are hidden from people who can't manage them", async () => {
    expect(await as(u.clientUser, (tx) => tx.select().from(invitations))).toHaveLength(0);
    expect(await as(u.other, (tx) => tx.select().from(invitations))).toHaveLength(0);
    // Client admins see client invites, not agency-team invites.
    const seen = await as(u.clientAdmin, (tx) => tx.select({ s: invitations.subAccountId }).from(invitations));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.s === subId)).toBe(true);
  });
});

describe("accepting", () => {
  it("adds the invitee to the client team with the chosen modules (email match is case-insensitive)", async () => {
    const token = await invite(u.owner, {
      email: "invitee@example.com",
      subAccountId: subId,
      subAccountRole: "user",
      modules: ["contacts", "opportunities"],
    });
    const info = await as(u.invitee, (tx) => tx.execute<{ status: string; sub_account_name: string }>(sql`select * from app.get_invitation(${token})`));
    expect(info[0]).toMatchObject({ status: "pending", sub_account_name: "Client" });

    await accept(u.invitee, token);
    const [m] = await t.admin
      .select()
      .from(subAccountMembers)
      .where(and(eq(subAccountMembers.subAccountId, subId), eq(subAccountMembers.userId, u.invitee)));
    expect(m).toMatchObject({ role: "user", modules: ["contacts", "opportunities"] });

    // A used link can't be used again.
    expect(await pgError(accept(u.invitee, token))).toBe("22023");
  });

  it("refuses someone with a different email", async () => {
    const token = await invite(u.owner, { email: "someone-else@example.com", agencyRole: "staff" });
    expect(await pgError(accept(u.invitee, token))).toBe("42501");
  });

  it("refuses expired and revoked invitations", async () => {
    const expired = await invite(u.owner, { email: "invitee@example.com", agencyRole: "staff" }, inDays(-1));
    expect(await pgError(accept(u.invitee, expired))).toBe("22023");

    const revoked = await invite(u.owner, { email: "invitee@example.com", agencyRole: "staff" });
    await as(u.owner, (tx) =>
      tx.update(invitations).set({ revokedAt: new Date() }).where(eq(invitations.tokenHash, hash(revoked))),
    );
    expect(await pgError(accept(u.invitee, revoked))).toBe("22023");
  });

  it("agency invitations make the invitee agency staff", async () => {
    const token = await invite(u.owner, { email: "invitee@example.com", agencyRole: "staff" });
    await accept(u.invitee, token);
    const subs = await as(u.invitee, (tx) => tx.select({ id: subAccounts.id }).from(subAccounts));
    expect(subs.map((s) => s.id)).toEqual([subId]);
    const [m] = await t.admin
      .select()
      .from(agencyMembers)
      .where(and(eq(agencyMembers.agencyId, agencyId), eq(agencyMembers.userId, u.invitee)));
    expect(m?.role).toBe("staff");
  });

  it("the invite page names a custom role picked for the invitation", async () => {
    const [role] = await t.admin
      .insert(roles)
      .values({ agencyId, level: "agency", name: "Agency staff (limited)" })
      .returning({ id: roles.id });
    const roleName = (userId: string, token: string) =>
      as(userId, (tx) => tx.execute<{ n: string | null }>(sql`select app.invitation_role_name(${token}) as n`)).then((r) => r[0]!.n);
    const custom = await invite(u.owner, { email: "invitee@example.com", agencyRole: "staff", roleId: role!.id });
    expect(await roleName(u.invitee, custom)).toBe("Agency staff (limited)");
    const plain = await invite(u.owner, { email: "invitee@example.com", agencyRole: "staff" });
    expect(await roleName(u.invitee, plain)).toBeNull();
    expect(await roleName(u.invitee, "nope")).toBeNull();
    // Signed out (no auth.uid()): nothing, and anon can't call it at all.
    const anonOk = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('anon', 'app.invitation_role_name(text)', 'execute') as ok`);
    expect(anonOk[0]!.ok).toBe(false);
  });

  it("unknown tokens reveal nothing", async () => {
    const rows = await as(u.invitee, (tx) => tx.execute(sql`select * from app.get_invitation('nope')`));
    expect(rows).toHaveLength(0);
    expect(await pgError(accept(u.invitee, "nope"))).toBe("P0002");
  });
});
