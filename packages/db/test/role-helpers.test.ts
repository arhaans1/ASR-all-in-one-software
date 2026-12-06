import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, withAnon, withService, type Database, type UserTx } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

/**
 * withAnon and withService now set the claims and the role in one statement (set_config('role', ..., true), as withUser
 * already did) instead of two (set_config, then SET LOCAL ROLE): one round trip fewer for every public page and
 * background step. These tests run the previous helpers (copied below) and the new ones side by side: the same role and
 * claims inside, nothing left behind afterwards, the same refusals, and only logins granted app_service can use it.
 */

type Helper = <T>(db: Database, fn: (tx: UserTx) => Promise<T>) => Promise<T>;

// As of #272.
const oldAnon: Helper = (db, fn) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
    await tx.execute(sql`set local role anon`);
    return fn(tx);
  });
const oldService: Helper = (db, fn) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"service"}', true)`);
    await tx.execute(sql`set local role app_service`);
    return fn(tx);
  });

const pairs: [string, Helper, Helper][] = [
  ["withAnon", oldAnon, withAnon],
  ["withService", oldService, withService],
];

let t: TestDb;
let one: Database; // one connection, so "afterwards" is the same session
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const granted = `asr_granted_${suffix}`;
const outsider = `asr_outsider_${suffix}`;
const password = `pw_${suffix}`; // a throwaway login on the test server, dropped afterwards
let server: postgres.Sql;
const logins: Database[] = [];

const who = sql`select current_user as u, session_user as s, current_setting('role') as r, current_setting('request.jwt.claims', true) as claims`;
const read = async (db: Database, helper: Helper) => [...(await helper(db, (tx) => tx.execute(who)))];
const failure = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: Error) => ((e.cause as Error | undefined)?.message ?? e.message).replace(/"(asr_[a-z]+)_[0-9_]+"/g, '"$1"'),
  );
function connectAs(role: string): Database {
  const url = new URL(t.url);
  url.username = role;
  url.password = password;
  const db = createDatabase(url.toString(), { max: 1 });
  logins.push(db);
  return db;
}

beforeAll(async () => {
  t = await createTestDb();
  one = createDatabase(t.url, { max: 1 });
  server = postgres(t.url, { max: 1, onnotice: () => {} });
  await server.unsafe(`create role ${granted} login password '${password}'; grant app_service to ${granted}`);
  await server.unsafe(`create role ${outsider} login password '${password}'`);
});

afterAll(async () => {
  for (const db of logins) await db.$client.end();
  await one?.$client.end();
  await server?.unsafe(`drop role if exists ${granted}; drop role if exists ${outsider}`);
  await server?.end();
  await t?.cleanup();
});

describe("withAnon / withService set the role in one statement", () => {
  for (const [name, before, after] of pairs) {
    it(`${name}: same role and claims inside the transaction`, async () => {
      const a = await read(one, before);
      const b = await read(one, after);
      expect(b).toEqual(a);
      expect(b[0]!.u).toBe(name === "withAnon" ? "anon" : "app_service");
      expect(JSON.parse(String(b[0]!.claims))).toEqual({ role: name === "withAnon" ? "anon" : "service" });
    });

    it(`${name}: nothing is left on the connection afterwards, also after an error`, async () => {
      const base = [...(await one.execute(who))];
      for (const helper of [before, after]) {
        await helper(one, (tx) => tx.execute(sql`select 1`));
        expect([...(await one.execute(who))]).toEqual(base);
        await failure(helper(one, (tx) => tx.execute(sql`select 1/0`)));
        expect([...(await one.execute(who))]).toEqual(base);
      }
      expect(base[0]!.r).toBe("none");
    });

    it(`${name}: tables give the same answer (refused, or no rows through RLS)`, async () => {
      await t.admin.execute(sql`insert into auth.users (email) values (${`owner-${name}@example.com`}) on conflict do nothing`);
      const q = (helper: Helper) =>
        helper(one, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from auth.users`)).then((r) => `rows ${r[0]!.n}`, (e: Error) => (e.cause as Error | undefined)?.message ?? e.message);
      const a = await q(before);
      expect(await q(after)).toBe(a);
      expect(a).toMatch(/permission denied|rows 0/);
    });
  }

  it("withService works only from a login granted app_service, as before", async () => {
    const ok = connectAs(granted);
    expect(await read(ok, withService)).toEqual(await read(ok, oldService));
    expect((await read(ok, withService))[0]!.u).toBe("app_service");

    const no = connectAs(outsider);
    const a = await failure(read(no, oldService));
    expect(await failure(read(no, withService))).toBe(a);
    expect(a).toMatch(/permission denied to set role "app_service"/);
    // anon is not granted to it either
    expect(await failure(read(no, withAnon))).toBe(await failure(read(no, oldAnon)));
  });
});
