import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./helpers";

/**
 * API roles' table rights (docs/ARCHITECTURE.md, migration 1155): RLS can't stop TRUNCATE, so neither anon nor
 * authenticated may truncate any public table, today's or one a later migration creates.
 */
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t?.cleanup();
});

describe("API roles and TRUNCATE", () => {
  it("no public table lets anon or authenticated truncate it", async () => {
    const rows = await t.admin.execute<{ role: string; table: string }>(sql`
      select r.role, c.relname as table
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      cross join (values ('anon'), ('authenticated')) r(role)
      where n.nspname = 'public' and c.relkind in ('r', 'p') and has_table_privilege(r.role, c.oid, 'TRUNCATE')
      order by 1, 2`);
    expect([...rows]).toEqual([]);
  });

  it("a table made later doesn't get it either, while service_role keeps it", async () => {
    await t.admin.execute(sql`create table public.grants_probe (id int)`);
    try {
      const [row] = await t.admin.execute<{ anon: boolean; authenticated: boolean; service: boolean; select: boolean }>(sql`
        select has_table_privilege('anon', 'public.grants_probe', 'TRUNCATE') as anon,
          has_table_privilege('authenticated', 'public.grants_probe', 'TRUNCATE') as authenticated,
          has_table_privilege('service_role', 'public.grants_probe', 'TRUNCATE') as service,
          has_table_privilege('authenticated', 'public.grants_probe', 'SELECT') as select`);
      expect(row).toEqual({ anon: false, authenticated: false, service: true, select: true });
    } finally {
      await t.admin.execute(sql`drop table public.grants_probe`);
    }
  });
});
