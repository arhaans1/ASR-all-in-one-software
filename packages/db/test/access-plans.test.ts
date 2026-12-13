import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, withUser, type Database } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

/**
 * The permission and access helpers plan their queries once per connection (plan_cache_mode = force_generic_plan,
 * migration 1008) instead of on every call. A later CREATE OR REPLACE FUNCTION of one of them drops that setting
 * unless it repeats it: this test fails then, so the setting can't be lost without notice.
 */
const GENERIC = [
  "my_permissions(uuid)",
  "sub_account_feature_states(uuid)",
  "can_uncached(uuid, text)",
  "data_scope_uncached(uuid)",
  "can_agency(uuid, text)",
  "can_access_sub_account(uuid)",
  "platform_sub_access_uncached(uuid)",
  "has_sub_account_in_agency(uuid)",
  "is_sub_account_member(uuid)",
  "is_agency_member(uuid)",
];

let t: TestDb;
let db: Database;

beforeAll(async () => {
  t = await createTestDb();
  db = createDatabase(t.url, { max: 1 });
});

afterAll(async () => {
  await db?.$client.end();
  await t?.cleanup();
});

describe("access helpers use generic plans", () => {
  it.each(GENERIC)("app.%s keeps plan_cache_mode = force_generic_plan (and its empty search_path)", async (fn) => {
    const [row] = await t.admin.execute<{ config: string[] | null }>(sql`select proconfig as config from pg_proc where oid = ${`app.${fn}`}::regprocedure`);
    expect(row?.config).toContain("plan_cache_mode=force_generic_plan");
    expect(row?.config).toContain('search_path=""');
  });

  it("the setting stays inside the function: the caller's plan_cache_mode is unchanged", async () => {
    const user = await t.createUser(`plans-${Date.now()}@example.com`);
    const mode = await withUser(db, { sub: user }, async (tx) => {
      await tx.execute(sql`select app.my_permissions(gen_random_uuid())`);
      await tx.execute(sql`select app.can_access_sub_account(gen_random_uuid())`);
      const [r] = await tx.execute<{ mode: string }>(sql`select current_setting('plan_cache_mode') as mode`);
      return r!.mode;
    });
    expect(mode).toBe("auto");
  });
});
