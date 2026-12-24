import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";
import { workerDb, type WorkerDb } from "../src/db";

// The worker's connections against a real database behind a line that can go dead without closing: queries go in, no
// answer ever comes back. That is what a database restart did on Dec 22.
let t: TestDb;
let proxy: Server;
let url: string;
const sockets = new Set<Socket>();
/** Connections made while this is set never hear from the database again; `dead` ones neither. */
let dead = new WeakSet<Socket>();
let connections = 0;
const open: WorkerDb[] = [];
const make = (opts: Partial<Parameters<typeof workerDb>[1]> = {}) => {
  const db = workerDb(url, { max: 2, timeoutMs: 400, ...opts });
  open.push(db);
  return db;
};
const one = (db: WorkerDb) => db.run(async (tx) => [...(await tx.execute<{ n: number }>("select 1 as n"))]);

beforeAll(async () => {
  t = await createTestDb();
  const target = new URL(t.url);
  const [port, host] = [Number(target.port), target.hostname];
  proxy = createServer((client) => {
    connections++;
    const server = connect(port, host);
    sockets.add(client);
    client.on("data", (d) => server.write(d));
    server.on("data", (d) => void (dead.has(client) || client.write(d)));
    client.on("close", () => (sockets.delete(client), server.destroy()));
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
    server.on("close", () => void (dead.has(client) || client.end()));
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  target.hostname = "127.0.0.1";
  target.port = String((proxy.address() as AddressInfo).port);
  url = target.toString();
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
  dead = new WeakSet();
});
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await new Promise((r) => proxy?.close(r));
  await t?.cleanup();
});

describe("the worker's database connections", () => {
  it("a dead line ends every waiting call in time, and the next call works on new connections", async () => {
    const log = vi.fn();
    const db = make({ log });
    await Promise.all([one(db), one(db)]);
    const before = connections;
    for (const s of sockets) dead.add(s);
    const at = Date.now();
    // Two on the connections, five in line behind them.
    const all = await Promise.allSettled(Array.from({ length: 7 }, () => one(db)));
    expect(Date.now() - at).toBeLessThan(1500);
    expect(all.map((r) => (r.status === "rejected" ? (r.reason as { code: string }).code : "ok"))).toEqual(Array(7).fill("DB_TIMEOUT"));
    // Replaced once, not once per call.
    expect(log).toHaveBeenCalledTimes(1);
    expect(await one(db)).toEqual([{ n: 1 }]);
    expect(connections).toBe(before + 1);
    // The old sockets are closed, not left behind.
    await vi.waitFor(() => expect(sockets.size).toBe(1));
  });

  it("calls that joined the line later end as timed out too, when the first one's limit replaces the connections", async () => {
    const db = make();
    await Promise.all([one(db), one(db)]);
    for (const s of sockets) dead.add(s);
    const calls: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      calls.push(one(db).then(() => "ok", (e: { code?: string }) => e.code));
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await Promise.all(calls)).toEqual(Array(5).fill("DB_TIMEOUT"));
    expect(await one(db)).toEqual([{ n: 1 }]);
  });

  it("the database ends a slow statement or a wait for a lock itself, and the connection stays", async () => {
    const db = make({ timeoutMs: 5000, limits: { statementMs: 200, lockMs: 100, idleMs: 1000 } });
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);
    expect(await code(db.run((tx) => tx.execute("select pg_sleep(3)")))).toBe("57014");
    await t.admin.transaction(async (tx) => {
      await tx.execute("select pg_advisory_xact_lock(77)");
      expect(await code(db.run((x) => x.execute("select pg_advisory_xact_lock(77)")))).toBe("55P03");
    });
    const answered = db.answeredAt();
    await new Promise((r) => setTimeout(r, 5));
    // The limits are the transaction's own, and it runs as app_service.
    const [row] = await db.run((tx) => tx.execute<{ s: string; role: string }>("select current_setting('statement_timeout') as s, current_user::text as role"));
    expect(row).toEqual({ s: "200ms", role: "app_service" });
    expect(db.answeredAt()).toBeGreaterThan(answered);
  });

  it("carries on after the database closes its connections (a restart)", async () => {
    const db = make({ timeoutMs: 3000 });
    await one(db);
    for (const s of sockets) s.destroy();
    await vi.waitFor(async () => expect(await one(db)).toEqual([{ n: 1 }]), { timeout: 5000 });
  });
});
