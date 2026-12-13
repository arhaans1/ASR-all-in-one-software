import { createServer, Socket, type Server } from "node:net";
import { performance } from "node:perf_hooks";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * postgres.js reads the server's array types (one query on pg_catalog.pg_type) before the first query of every new
 * connection. The app closes connections after 20 s unused (packages/db/src/client.ts), so a click after a short pause
 * paid that extra round trip again. patches/postgres@3.4.9.patch reads them once per pool (again after 10 minutes).
 * These tests count the lookups and round trips through a small TCP proxy.
 */

let proxy: Server;
let port: number;
let lookups = 0; // pg_type lookups sent by clients
let writes = 0; // client -> server writes (one per round trip the client waits for)
const pools: postgres.Sql[] = [];

function pool(options: postgres.Options<Record<string, never>> = {}) {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.host = `127.0.0.1:${port}`;
  // The same settings as the app's pool (createDatabase), with a short idle timeout so connections close in the test.
  const sql = postgres(url.toString(), { prepare: false, max: 1, idle_timeout: 0.2, onnotice: () => {}, ...options });
  pools.push(sql);
  return sql;
}

const closed = () => new Promise((ok) => setTimeout(ok, 500)); // past the 0.2 s idle timeout

beforeAll(async () => {
  const target = new URL(process.env.TEST_DATABASE_URL!);
  proxy = createServer((client) => {
    const server = new Socket();
    server.connect(Number(target.port || 5432), target.hostname);
    client.setNoDelay(true);
    server.setNoDelay(true);
    client.on("data", (d) => {
      writes++;
      if (d.includes("pg_catalog.pg_type")) lookups++;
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
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  for (const p of pools) await p.end();
  proxy?.close();
});

describe("postgres.js reads the array types once per pool, not on every new connection", () => {
  it("a connection opened after the first one closed skips the lookup, and arrays still parse", async () => {
    const sql = pool();
    const before = lookups;
    expect(await sql`select ${["a", "b"]}::text[] as tags, '{1,2}'::int[] as ids`).toEqual([{ tags: ["a", "b"], ids: [1, 2] }]);
    expect(lookups - before).toBe(1);

    await closed();
    const w = writes;
    expect(await sql`select ${["c"]}::text[] as tags, '{3}'::int[] as ids, '{11111111-1111-4111-8111-111111111111}'::uuid[] as u`).toEqual([
      { tags: ["c"], ids: [3], u: ["11111111-1111-4111-8111-111111111111"] },
    ]);
    expect(lookups - before).toBe(1); // no second lookup
    const reconnect = writes - w;

    // A pool's first connection still does the lookup: one round trip more, which every reconnect paid before.
    const old = pool();
    const w2 = writes;
    await old`select ${["c"]}::text[] as tags`;
    expect(writes - w2).toBe(reconnect + 1); // a first connection: startup + lookup + query
  });

  it("several connections of one pool share the types", async () => {
    const sql = pool({ max: 3 });
    const before = lookups;
    await sql`select 1`;
    // Three at once: two more connections open, with no lookup of their own.
    const rows = await Promise.all([1, 2, 3].map((n) => sql`select ${[String(n)]}::text[] as v, pg_sleep(0.05)`));
    expect(rows.map((r) => r[0]!.v)).toEqual([["1"], ["2"], ["3"]]);
    expect(lookups - before).toBe(1);
  });

  it("reads them again after 10 minutes (types added since)", async () => {
    const sql = pool();
    const before = lookups;
    await sql`select 1`;
    await closed();
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 11 * 60_000);
    await sql`select 1`;
    expect(lookups - before).toBe(2);
  });

  it("each pool keeps its own (another database can have other type ids)", async () => {
    const before = lookups;
    await pool()`select 1`;
    await pool()`select 1`;
    expect(lookups - before).toBe(2);
  });
});
