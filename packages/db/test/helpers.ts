import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { createDatabase, type Database } from "../src/client";
import { runMigrations } from "../src/migrate";

export type TestDb = {
  /** Superuser connection: bypasses RLS. Use only to arrange test data. */
  admin: Database;
  url: string;
  createUser: (email: string) => Promise<string>;
  cleanup: () => Promise<void>;
};

/** Creates a fresh, migrated database for one test file and drops it afterwards. */
export async function createTestDb(): Promise<TestDb> {
  const baseUrl = process.env.TEST_DATABASE_URL;
  if (!baseUrl) {
    throw new Error("TEST_DATABASE_URL is not set. Run `bash scripts/test-db.sh start` and export the URL it prints.");
  }
  const name = `asr_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const server = postgres(baseUrl, { max: 1, onnotice: () => {} });
  await server.unsafe(`CREATE DATABASE ${name}`);

  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const dbUrl = url.toString();

  const setup = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await setup.unsafe(await readFile(new URL("./supabase-stub.sql", import.meta.url), "utf8"));
  await setup.end();
  await runMigrations(dbUrl);
  // Most tests aren't about plan limits: give test agencies no limits unless a test sets a plan.
  const tweak = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await tweak.unsafe(`ALTER TABLE public.agencies ALTER COLUMN plan SET DEFAULT 'unlimited'`);
  await tweak.end();

  const admin = createDatabase(dbUrl, { max: 3 });
  const raw = postgres(dbUrl, { max: 1, onnotice: () => {} });

  return {
    admin,
    url: dbUrl,
    async createUser(email) {
      const [row] = await raw<{ id: string }[]>`
        INSERT INTO auth.users (email, raw_user_meta_data)
        VALUES (${email}, ${raw.json({ full_name: email.split("@")[0] ?? email })})
        RETURNING id`;
      return row!.id;
    },
    async cleanup() {
      await raw.end();
      await admin.$client.end();
      await server.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await server.end();
    },
  };
}
