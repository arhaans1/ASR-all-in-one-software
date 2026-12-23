import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATABASE_BUSY_DIGEST, defaultLimits, isDatabaseBusy, withAnon, withService, withServiceRolledBack, withUser, type UserTx } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

let t: TestDb;
beforeAll(async () => void (t = await createTestDb()));
afterAll(async () => t?.cleanup());

const limits = async (tx: UserTx) => {
  const [r] = await tx.execute<{ statement: string; idle: string; lock: string }>(
    sql`select current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle, current_setting('lock_timeout') as lock`,
  );
  return { ...r };
};

// docs/ARCHITECTURE.md "Time limits": a slow page or a stopped server function can't hold a database connection for long.
describe("time limits of a transaction", () => {
  it("each kind of request has its own, for its transaction only", async () => {
    const id = await t.createUser("limits@example.com");
    expect(await withUser(t.admin, { sub: id }, limits)).toEqual({ statement: "30s", idle: "1min", lock: "0" });
    expect(await withAnon(t.admin, limits)).toEqual({ statement: "10s", idle: "1min", lock: "0" });
    expect(await withService(t.admin, limits)).toEqual({ statement: "55s", idle: "1min", lock: "0" });
    expect(await withServiceRolledBack(t.admin, limits)).toEqual({ statement: "55s", idle: "1min", lock: "0" });
    expect(await withService(t.admin, limits, { statementMs: 2000, lockMs: 1000, idleMs: 3000 })).toEqual({ statement: "2s", idle: "3s", lock: "1s" });
    const before = await t.admin.transaction(limits);
    expect(before.idle).toBe("0");
  });

  it("a statement over its limit is stopped and reads as busy", async () => {
    const error = await withService(t.admin, (tx) => tx.execute(sql`select pg_sleep(5)`), { statementMs: 1000, idleMs: 5000 }).catch((e: unknown) => e);
    expect(isDatabaseBusy(error)).toBe(true);
    // What the page's error screen goes by (apps/web/src/app/global-error.tsx); other failures don't carry it.
    expect((error as { digest?: string }).digest).toBe(DATABASE_BUSY_DIGEST);
    const wrong = await withService(t.admin, (tx) => tx.execute(sql`select nothing_here`)).catch((e: unknown) => e);
    expect([isDatabaseBusy(wrong), (wrong as { digest?: string }).digest]).toEqual([false, undefined]);
  });

  it("takes sensible values from the environment", () => {
    expect(defaultLimits("user", { DB_STATEMENT_TIMEOUT_MS: "45000", DB_IDLE_TX_TIMEOUT_MS: "20000" })).toEqual({ statementMs: 45_000, idleMs: 20_000 });
    expect(defaultLimits("anon", { DB_ANON_STATEMENT_TIMEOUT_MS: "5000" }).statementMs).toBe(5000);
    expect(defaultLimits("service", { DB_SERVICE_STATEMENT_TIMEOUT_MS: "90000" }).statementMs).toBe(90_000);
    for (const bad of ["", "0", "999", "120001", "off", "-5"]) expect(defaultLimits("user", { DB_STATEMENT_TIMEOUT_MS: bad }).statementMs).toBe(30_000);
  });
});
