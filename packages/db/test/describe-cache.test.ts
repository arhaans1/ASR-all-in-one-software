import { createServer, Socket, type Server } from "node:net";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/client";

/**
 * postgres.js (patched, patches/postgres@3.4.9.patch) remembers the parameter types the server reported for a query
 * text, so running the same query again needs one round trip instead of two (Describe, then Bind/Execute). These
 * tests check the results are the same either way, and count the round trips through a small TCP proxy.
 */

let base: postgres.Sql;
let name: string;
let proxy: Server;
let port: number;
let writes = 0; // client -> server writes seen by the proxy
const clients: { $client: postgres.Sql }[] = [];

function connect(): Database {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.host = `127.0.0.1:${port}`;
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString(), { max: 1 });
  clients.push(db);
  return db;
}

/** Client -> server writes while `fn` runs (one per round trip the client waits for). */
async function trips(fn: () => Promise<unknown>) {
  const before = writes;
  await fn();
  return writes - before;
}

beforeAll(async () => {
  base = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
  name = `asr_describe_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await base.unsafe(`CREATE DATABASE ${name}`);
  const target = new URL(process.env.TEST_DATABASE_URL!);
  proxy = createServer((client) => {
    const server = new Socket();
    server.connect(Number(target.port || 5432), target.hostname);
    client.setNoDelay(true);
    server.setNoDelay(true);
    client.on("data", (d) => {
      writes++;
      server.write(d);
    });
    server.on("data", (d) => client.write(d));
    client.on("close", () => server.destroy());
    server.on("close", () => client.destroy());
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
  });
  await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok));
  port = (proxy.address() as { port: number }).port;

  const setup = connect();
  await setup.execute(sql.raw(`
    create type mood as enum ('happy', 'sad');
    create table things (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      qty int,
      price numeric(10,2),
      done boolean not null default false,
      tags text[] not null default '{}',
      data jsonb not null default '{}',
      at timestamptz,
      feel mood
    );
    insert into things (id, name, qty, price, done, tags, data, at, feel) values
      ('11111111-1111-4111-8111-111111111111', 'One', 1, 9.99, true, '{a,b}', '{"k": 1}', '2026-12-01T10:00:00Z', 'happy'),
      ('22222222-2222-4222-8222-222222222222', 'Two', 2, 19.50, false, '{b}', '{"k": 2}', '2026-12-02T10:00:00Z', 'sad'),
      ('33333333-3333-4333-8333-333333333333', 'Three', null, null, false, '{}', '{}', null, null);
  `));
});

afterAll(async () => {
  for (const c of clients) await c.$client.end();
  proxy?.close();
  await base?.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await base?.end();
});

// Queries with every kind of parameter the app sends: text, numbers, booleans, uuids, arrays (as JS arrays and as
// literals), JSON (drizzle sends it as a string), enums, timestamps (as ISO strings), nulls, and an untyped `select $1`.
const queries = [
  sql`select name from things where name = ${"Two"}`,
  sql`select name from things where qty > ${1} order by name`,
  sql`select name from things where price >= ${"10.00"} or price = ${9.99} order by name`,
  sql`select name from things where done = ${true}`,
  sql`select name from things where id = ${"33333333-3333-4333-8333-333333333333"}`,
  sql`select name from things where id in ${["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]} order by name`,
  sql`select name from things where id = any(${sql.param("{11111111-1111-4111-8111-111111111111}")}::uuid[])`,
  sql`select name from things where tags && ${sql.param(["a"])}`,
  sql`select name from things where tags @> ${"{b}"} order by name`,
  sql`select name from things where data @> ${JSON.stringify({ k: 2 })}`,
  sql`select name from things where feel = ${"happy"}`,
  sql`select name from things where at < ${"2026-12-01T12:00:00.000Z"}`,
  sql`select name from things where qty is not distinct from ${null}`,
  sql`select ${"plain"} as v, ${42} as n, ${false} as b, ${null} as z`,
  sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: "x", role: "authenticated" })}, true) as c`,
  sql`update things set data = data || ${JSON.stringify({ seen: true })}, tags = ${sql.param(["x", "y"])} where name = ${"Three"} returning name, tags, data`,
];

describe("postgres.js remembers parameter types (one round trip for repeated queries)", () => {
  it("gives the same results the first time (described) and after (remembered types)", async () => {
    const db = connect();
    const first = [];
    for (const q of queries) first.push([...(await db.execute(q))]);
    const again = [];
    for (const q of queries) again.push([...(await db.execute(q))]);
    expect(again).toEqual(first);
    const names = first.map((rows) => rows.map((r) => r.name));
    expect(names.slice(0, 13)).toEqual([["Two"], ["Two"], ["One", "Two"], ["One"], ["Three"], ["One", "Two"], ["One"], ["One"], ["One", "Two"], ["Two"], ["One"], ["One"], ["Three"]]);
    expect(first[13]).toEqual([{ v: "plain", n: "42", b: false, z: null }]); // untyped $1..$4 are text on the server, as before
    expect(first[15]).toEqual([{ name: "Three", tags: ["x", "y"], data: { seen: true } }]);

    // A fresh client (no remembered types) gives the same too.
    const fresh = connect();
    const third = [];
    for (const q of queries) third.push([...(await fresh.execute(q))]);
    expect(third).toEqual(first);
  });

  it("a repeated query with parameters needs one round trip instead of two; one without parameters always one", async () => {
    const db = connect();
    await db.execute(sql`select 1`); // connect (and postgres.js's own type lookup) first
    const q = () => db.execute(sql`select name from things where name = ${"One"} and qty = ${1}`);
    expect(await trips(q)).toBe(2);
    expect(await trips(q)).toBe(1);
    expect(await trips(q)).toBe(1);
    // Another value is the same query text: still one.
    expect(await trips(() => db.execute(sql`select name from things where name = ${"Two"} and qty = ${2}`))).toBe(1);
    expect(await trips(() => db.execute(sql`select count(*) from things`))).toBe(1);
  });

  it("each client keeps its own (another database can have other type ids)", async () => {
    const a = connect();
    const b = connect();
    await a.execute(sql`select 1`);
    await b.execute(sql`select 1`);
    const q = (db: Database) => db.execute(sql`select name from things where feel = ${"sad"}`);
    expect(await trips(() => q(a))).toBe(2);
    expect(await trips(() => q(a))).toBe(1);
    expect(await trips(() => q(b))).toBe(2);
  });

  it("if a column's type changes under a running app, the query fails once, then asks the server again", async () => {
    const db = connect();
    await db.execute(sql.raw(`create table codes (code text); insert into codes values ('44444444-4444-4444-8444-444444444444')`));
    const q = () => db.execute(sql`select count(*)::int as n from codes where code = ${"44444444-4444-4444-8444-444444444444"}`);
    expect([...(await q())]).toEqual([{ n: 1 }]);
    await db.execute(sql.raw(`alter table codes alter column code type uuid using code::uuid`));
    const error = await q().then(() => null, (e: Error) => e);
    expect((error?.cause as Error | undefined)?.message).toMatch(/operator does not exist: uuid = text/);
    expect([...(await q())]).toEqual([{ n: 1 }]);
  });

  it("works inside transactions, as every request does", async () => {
    const db = connect();
    const run = () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: "y" })}, true)`);
        return [...(await tx.execute(sql`select name from things where qty = ${2}`))];
      });
    const first = await run();
    expect(await run()).toEqual(first);
    expect(first).toEqual([{ name: "Two" }]);
  });
});
