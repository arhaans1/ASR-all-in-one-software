import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./helpers";

// Migration 0436: the retired test Super Admin superadmin@example.com can't be signed up, renamed to, or made a
// platform admin again.
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});

const reason = (e: unknown) => (e as { cause?: Error }).cause?.message ?? (e as Error).message;

describe("retired test Super Admin", () => {
  it("can't sign up with superadmin@example.com, in any case", async () => {
    await expect(t.createUser("superadmin@example.com")).rejects.toThrow(/retired test account/);
    await expect(t.createUser(" SuperAdmin@Example.com")).rejects.toThrow(/retired test account/);
  });

  it("can't rename a sign-in to it, and other sign-ins still work as platform admins", async () => {
    const id = await t.createUser("owner@example.com");
    const err = await t.admin.execute(sql`update auth.users set email = 'superadmin@example.com' where id = ${id}`).catch((e) => e);
    expect(reason(err)).toMatch(/retired test account/);
    await t.admin.execute(sql`insert into public.platform_admins (user_id, role) values (${id}, 'owner')`);
    const rows = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.platform_admins where user_id = ${id}`);
    expect(rows[0]!.n).toBe(1);
  });

  it("can't make it a platform admin even if the sign-in slipped in before the guard", async () => {
    await t.admin.execute(sql`alter table auth.users disable trigger block_test_superadmin`);
    const id = await t.createUser("superadmin@example.com");
    await t.admin.execute(sql`alter table auth.users enable trigger block_test_superadmin`);
    const err = await t.admin.execute(sql`insert into public.platform_admins (user_id, role) values (${id}, 'owner')`).catch((e) => e);
    expect(reason(err)).toMatch(/can't be a platform admin/);
  });
});
