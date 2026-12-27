import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";
import { createDatabase, type Database } from "../src/client";
import { migrationsFolder, runMigrations } from "../src/migrate";

export type TestDb = {
  /** Superuser connection: bypasses RLS. Use only to arrange test data. */
  admin: Database;
  url: string;
  createUser: (email: string) => Promise<string>;
  cleanup: () => Promise<void>;
};

/** Most test agencies aren't about plan limits: no limits unless a test sets a plan. */
const TEST_TWEAKS = `ALTER TABLE public.agencies ALTER COLUMN plan SET DEFAULT 'unlimited'`;

/** A fingerprint of everything that goes into the migrated template: the Supabase stub, every migration and the tweaks. */
async function templateName(stub: string): Promise<string> {
  const hash = createHash("sha256").update(stub).update(TEST_TWEAKS);
  const files = (await readdir(migrationsFolder, { recursive: true })).filter((f) => f.endsWith(".sql") || f.endsWith(".json")).sort();
  for (const f of files) hash.update(f).update(await readFile(join(migrationsFolder, f)));
  return `asr_tpl_${hash.digest("hex").slice(0, 16)}`;
}

/**
 * The migrated database every test database is copied from (`CREATE DATABASE … TEMPLATE`), built once per set of
 * migrations instead of migrating ~400 files for every test file. Test files and packages run at the same time, so
 * building it is serialised with an advisory lock; a template from older migrations is dropped.
 */
async function ensureTemplate(server: postgres.Sql, baseUrl: string): Promise<string> {
  const stub = await readFile(new URL("./supabase-stub.sql", import.meta.url), "utf8");
  const name = await templateName(stub);
  const exists = async () => (await server`select 1 from pg_database where datname = ${name}`).length > 0;
  if (await exists()) return name;
  const lock = postgres(baseUrl, { max: 1, onnotice: () => {} });
  try {
    await lock`select pg_advisory_lock(hashtext('asr_test_template'))`;
    if (await exists()) return name;
    const building = `${name}_building_${process.pid}`;
    await server.unsafe(`DROP DATABASE IF EXISTS ${building}`);
    await server.unsafe(`CREATE DATABASE ${building}`);
    const url = new URL(baseUrl);
    url.pathname = `/${building}`;
    const setup = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await setup.unsafe(stub);
    await setup.end();
    await runMigrations(url.toString());
    const tweak = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await tweak.unsafe(TEST_TWEAKS);
    await tweak.end();
    await server.unsafe(`ALTER DATABASE ${building} RENAME TO ${name}`);
    // Templates from older migrations (another branch, an earlier run) are no longer needed.
    for (const { datname } of await server<{ datname: string }[]>`select datname from pg_database where datname like 'asr\_tpl\_%' and datname <> ${name}`) {
      await server.unsafe(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`).catch(() => {});
    }
    return name;
  } finally {
    await lock`select pg_advisory_unlock(hashtext('asr_test_template'))`.catch(() => {});
    await lock.end();
  }
}

/** Creates a fresh, migrated database for one test file (a copy of the migrated template) and drops it afterwards. */
let phones = 0;
/** A new valid Indian mobile number (E.164) each call: invitations and signups need one, and no two people share it. */
export const testPhone = () => `+9198${String(10_000_000 + ++phones)}`;

export async function createTestDb(): Promise<TestDb> {
  const baseUrl = process.env.TEST_DATABASE_URL;
  if (!baseUrl) {
    throw new Error("TEST_DATABASE_URL is not set. Run `bash scripts/test-db.sh start` and export the URL it prints.");
  }
  const name = `asr_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const server = postgres(baseUrl, { max: 1, onnotice: () => {} });
  const template = await ensureTemplate(server, baseUrl);
  await server.unsafe(`CREATE DATABASE ${name} TEMPLATE ${template}`);

  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const dbUrl = url.toString();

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
