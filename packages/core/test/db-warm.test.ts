import { createDatabase, withUser, type Database } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getSubAccountAccess, WARM_NOBODY, warmConnections, warmDatabase, warmQueries } from "../src";

let t: TestDb;
let pool: Database;
let owner: string;
let subAccountId: string;

beforeAll(async () => {
  t = await createTestDb();
  pool = createDatabase(t.url, { max: 4 });
  owner = await t.createUser("warm-owner@example.com");
  await withUser(t.admin, { sub: owner }, async (tx) => {
    const agencyId = await createAgency(tx, { name: "Warm Agency", slug: "warm-agency" });
    subAccountId = await createSubAccount(tx, { agencyId, name: "Warm Client" });
  });
});

afterAll(async () => {
  await pool?.$client.end();
  await t?.cleanup();
});

describe("connection warm-up", () => {
  it("runs on as many connections as it was asked for, at the same time", async () => {
    const r = await warmDatabase(pool, 4);
    expect(r.connections).toBe(4);
    expect(warmConnections(undefined)).toBe(6);
    expect(warmConnections("0")).toBe(0);
    expect(warmConnections("11")).toBe(6);
    expect(await warmDatabase(pool, 0)).toEqual({ connections: 0, ms: 0 });
  });

  it("is no one: it sees no account, no permission and no row", async () => {
    await t.admin.transaction(async (tx) => {
      await warmQueries(tx);
      expect(await getSubAccountAccess(tx, WARM_NOBODY, subAccountId)).toBeNull();
      const [row] = await tx.execute<{ role: string; perms: number; features: number; can: boolean; sub_accounts: number; memberships: number }>(sql`select current_user as role,
        (select count(*)::int from app.my_permissions(${subAccountId}::uuid)) as perms,
        (select count(*)::int from app.sub_account_feature_states(${subAccountId}::uuid)) as features,
        app.can(${subAccountId}::uuid, 'contacts.view') as can,
        (select count(*)::int from public.sub_accounts) as sub_accounts, (select count(*)::int from public.memberships) as memberships`);
      expect(row).toEqual({ role: "authenticated", perms: 0, features: 0, can: false, sub_accounts: 0, memberships: 0 });
    });
    // The owner still sees their account (nothing the warm-up did stays behind on the connection).
    const access = await withUser(pool, { sub: owner }, (tx) => getSubAccountAccess(tx, owner, subAccountId));
    expect(access?.level).toBe("agency_owner");
  });
});
