import { createServer, type Server, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase, isDatabaseBusy, withAnon, type Database } from "../src/client";

/**
 * What the driver does when Supabase's pooler has no connection to give (docs/ARCHITECTURE.md "When the database is
 * busy"), against a stand-in for the pooler. Two faults of postgres.js took server functions down in the outage of
 * Dec 22: a rejection nobody awaited, and reconnecting forever (patches/postgres@3.4.9.patch).
 */

type Mode = "refuse-query" | "refuse-types" | "close-at-login" | "close-on-query" | "silent";
let server: Server | undefined;
let db: Database | undefined;
let logins = 0;

const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const ready = message("Z", Buffer.from("I"));
const signedIn = Buffer.concat([message("R", Buffer.alloc(4)), ready]);
const noConnection = message("E", Buffer.from("SFATAL\0VFATAL\0CXX000\0M(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms in Transaction mode\0\0"));

async function pooler(mode: Mode, connectTimeout = 1) {
  logins = 0;
  server = createServer((socket: Socket) => {
    let started = false;
    socket.on("error", () => {});
    socket.on("data", (data) => {
      if (!started) {
        started = true;
        logins++;
        if (mode === "close-at-login") socket.destroy();
        else if (mode !== "silent") socket.write(signedIn);
        return;
      }
      if (mode === "close-on-query") return socket.destroy();
      if (mode === "refuse-types" && !data.includes("pg_type")) return;
      socket.end(noConnection);
    });
  });
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as { port: number };
  db = createDatabase(`postgres://app:x@127.0.0.1:${port}/postgres`, { max: 1, connectTimeout });
  return db;
}

/** Runs `fn` and returns what it threw, with any rejection nobody handled meanwhile. */
async function failure(fn: () => Promise<unknown>) {
  const unhandled: unknown[] = [];
  const listeners = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (e) => unhandled.push(e));
  try {
    const error = await fn().then(
      () => null,
      (e: unknown) => e,
    );
    await new Promise((ok) => setTimeout(ok, 100));
    return { error, unhandled };
  } finally {
    process.removeAllListeners("unhandledRejection");
    for (const l of listeners) process.on("unhandledRejection", l);
  }
}

afterEach(async () => {
  await db?.$client.end({ timeout: 0 }).catch(() => {});
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  db = server = undefined;
});

const ask = (d: Database) => withAnon(d, (tx) => tx.execute(sql`select 1`));

describe("a pooler with no connection to give", () => {
  for (const mode of ["refuse-query", "refuse-types", "close-on-query"] as const) {
    it(`${mode}: the query fails as busy, and nothing is left unhandled`, async () => {
      const d = await pooler(mode);
      // Twice: the first query also opens the connection and reads the array types.
      for (let i = 0; i < 2; i++) {
        const { error, unhandled } = await failure(() => ask(d));
        expect(isDatabaseBusy(error)).toBe(true);
        expect(unhandled).toEqual([]);
      }
    });
  }

  it("close-at-login: gives up after three connections instead of reconnecting forever", async () => {
    const d = await pooler("close-at-login");
    const { error, unhandled } = await failure(() => ask(d));
    expect(isDatabaseBusy(error)).toBe(true);
    expect(unhandled).toEqual([]);
    expect(logins).toBe(3);
    // The pool still works: the next query tries again.
    expect(isDatabaseBusy((await failure(() => ask(d))).error)).toBe(true);
    expect(logins).toBe(6);
  });

  it("silent: fails once the sign-in took too long", async () => {
    const d = await pooler("silent");
    const started = Date.now();
    expect(isDatabaseBusy((await failure(() => ask(d))).error)).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("isDatabaseBusy", () => {
  it("knows trouble with the database from a wrong request", () => {
    const wrapped = (cause: unknown) => new Error("Failed query: select 1", { cause });
    expect(isDatabaseBusy(wrapped(Object.assign(new Error("(EMAXCONN) max client connections reached"), { code: "XX000" })))).toBe(true);
    expect(isDatabaseBusy(wrapped(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" })))).toBe(true);
    expect(isDatabaseBusy(wrapped(Object.assign(new Error("connection terminated: authentication did not complete"), { code: "XX000" })))).toBe(true);
    expect(isDatabaseBusy(wrapped(Object.assign(new Error("duplicate key value"), { code: "23505" })))).toBe(false);
    // A value a person typed is part of Drizzle's message, never a reason.
    expect(isDatabaseBusy(new Error("Failed query: insert … params: ECHECKOUTTIMEOUT"))).toBe(false);
    expect(isDatabaseBusy(new Error("Not found"))).toBe(false);
    for (const x of [null, undefined, "ECHECKOUTTIMEOUT", 5]) expect(isDatabaseBusy(x)).toBe(false);
  });
});
