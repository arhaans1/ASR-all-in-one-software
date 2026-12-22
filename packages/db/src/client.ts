import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * No Drizzle schema is passed to drizzle(): the app writes its queries with the query builder and `sql`, never the
 * relational `db.query.*` API, and passing the schema made every server bundle (the proxy too) load and run all of its
 * table definitions. Without it, and with `"sideEffects": false` in package.json, a page loads only the tables it uses
 * (docs/ARCHITECTURE.md "Cold starts").
 */
export type Database = PostgresJsDatabase & { $client: postgres.Sql };
/** A transaction in which row-level security applies as a specific signed-in user. */
export type UserTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The verified JWT claims of the signed-in user (from Supabase `auth.getClaims()`). */
export type UserClaims = {
  sub: string;
  role?: string;
  email?: string;
  /** "Log in as": the live impersonation session (sub is then the person being viewed as). */
  imp?: string;
  [key: string]: unknown;
};

/**
 * Connections each server instance may hold. Supabase's pooler takes at most 200 clients for the whole platform (this
 * plan), so a burst that starts many instances must stay under it: at 3, about 66 instances fit (at the old 5, 40 filled
 * it in a load test). DB_POOL_MAX (1–10) changes it without a deploy of new code.
 */
export const DEFAULT_POOL_MAX = 3;

export function poolMax(env: string | undefined = process.env.DB_POOL_MAX): number {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 10 ? n : DEFAULT_POOL_MAX;
}

/**
 * Seconds a connection may sit unused before it closes. Supabase's pooler takes at most 200 clients at once (this plan),
 * and a burst of visitors starts many server instances: without a limit, each kept its connections open for as long as
 * it lived. At 20 s, though, most clicks in the app came after a longer pause (reading a page) and opened a new
 * connection first (TLS, sign-in, often a hop between pooler nodes): about 4,400 new connections in 20 hours on
 * Dec 13. Two minutes covers a normal pause between clicks; a burst's instances still give theirs back soon after. DB_IDLE_TIMEOUT (5–600) changes it without a deploy of new code.
 */
export const DEFAULT_IDLE_TIMEOUT = 120;

export function idleTimeout(env: string | undefined = process.env.DB_IDLE_TIMEOUT): number {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) && n >= 5 && n <= 600 ? n : DEFAULT_IDLE_TIMEOUT;
}

/** `keepAlive`: seconds of silence before the system checks that the other end is still there; `connectTimeout`: seconds. */
export type DatabaseOptions = { max?: number; keepAlive?: number; connectTimeout?: number; idleTimeout?: number };

export function createDatabase(url: string, options: DatabaseOptions = {}): Database {
  const client = postgres(url, {
    // Supabase's transaction pooler (port 6543) does not support prepared statements. patches/postgres@3.4.9.patch
    // remembers each query's parameter types instead, so a repeated query takes one round trip (docs/ARCHITECTURE.md).
    prepare: false,
    max: options.max ?? poolMax(),
    idle_timeout: options.idleTimeout ?? idleTimeout(),
    ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
    ...(options.connectTimeout ? { connect_timeout: options.connectTimeout } : {}),
  });
  return drizzle(client);
}

const globalForDb = globalThis as unknown as { __asrDb?: Database };

/** Shared connection pool for the current process (reused across hot reloads in dev). */
export function getDatabase(): Database {
  if (!globalForDb.__asrDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalForDb.__asrDb = createDatabase(url);
  }
  return globalForDb.__asrDb;
}

/**
 * Run queries as a signed-in user, with Postgres row-level security enforced.
 *
 * This is how ALL user-facing reads and writes go through the database: it sets the same
 * JWT claims Supabase's own API would, then switches to the `authenticated` role, so
 * `auth.uid()` works in policies and nobody can read another tenant's rows even if app
 * code has a bug. The claims MUST come from a verified token, never from user input.
 */
export async function withUser<T>(db: Database, claims: UserClaims, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  if (!claims.sub) throw new Error("withUser: claims.sub is required");
  return db.transaction(async (tx) => {
    // One statement (one round trip fewer): set_config('role', ..., true) is the same as SET LOCAL ROLE.
    // request.jwt.claim.sub holds the same id as the claims' "sub". auth.uid() reads it first, so it no longer parses the
    // claims JSON on every call. Row-level security calls auth.uid() for every row it checks, so this made each row
    // cost about twice as much. Nothing a person can call changes the claims inside this transaction: the one function
    // that does is app.resolve_api_token, which only anon can run (withAnon). packages/db/test/claim-sub.test.ts checks this.
    await tx.execute(
      sql`select set_config('request.jwt.claims', ${JSON.stringify({ ...claims, role: "authenticated" })}, true), set_config('request.jwt.claim.sub', ${claims.sub}, true), set_config('role', 'authenticated', true)`,
    );
    // An impersonated request only runs while its session is live (checked in the database).
    if (claims.imp) await tx.execute(sql`select app.assert_impersonation()`);
    return fn(tx);
  });
}

/**
 * Run queries as an anonymous visitor (the `anon` role): used only for public pages, which read
 * published content through SECURITY DEFINER functions granted to anon. No tables are readable.
 */
export async function withAnon<T>(db: Database, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    // One statement, as in withUser (set_config('role', ..., true) is SET LOCAL ROLE).
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"anon"}', true), set_config('role', 'anon', true)`);
    return fn(tx);
  });
}

/** Limits the database itself keeps for one transaction (milliseconds): a statement, waiting for a lock, and silence from us. */
export type TxLimits = { statementMs: number; lockMs: number; idleMs: number };

/**
 * Run trusted server-side steps as `app_service`: reading a client's encrypted payment keys,
 * recording checkouts and applying payment/billing events after a verified webhook or provider
 * check. Never call it with unverified input deciding what changes. No tables are readable.
 */
export async function withService<T>(db: Database, fn: (tx: UserTx) => Promise<T>, limits?: TxLimits): Promise<T> {
  // In the same statement, for this transaction only.
  const kept = limits
    ? sql`, set_config('statement_timeout', ${String(limits.statementMs)}, true), set_config('lock_timeout', ${String(limits.lockMs)}, true), set_config('idle_in_transaction_session_timeout', ${String(limits.idleMs)}, true)`
    : sql``;
  return db.transaction(async (tx) => {
    // One statement, as in withUser. Assuming app_service is still checked the same way: only logins granted it can.
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('role', 'app_service', true)${kept}`);
    return fn(tx);
  });
}

const ROLLED_BACK = Symbol("rolled back");

/**
 * Like withService, but nothing it writes is kept: the transaction is always rolled back. For a team member's
 * read-only preview of the student portal, whose reads also record things (last seen, notifications read).
 */
export async function withServiceRolledBack<T>(db: Database, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  let out: { value: T } | undefined;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('role', 'app_service', true)`);
      out = { value: await fn(tx) };
      throw ROLLED_BACK;
    });
  } catch (error) {
    if (error !== ROLLED_BACK) throw error;
  }
  return out!.value;
}

/** The stand-in couldn't be added (e.g. the person may not add contacts): the caller falls back to a preview without it. */
export class StandInFailed extends Error {}

/**
 * A preview of the student portal as someone who doesn't exist: `addStandIn` runs as the signed-in person (row-level
 * security applies, claims from their verified token, as withUser), then `fn` as app_service (as withService), in one
 * transaction that is always rolled back. So the portal's own functions find the stand-in, and nobody else ever can:
 * nothing is committed. A refused or stuck `addStandIn` (its row waits at most 5 s for another preview's) throws StandInFailed.
 */
export async function withStandInRolledBack<T>(db: Database, claims: UserClaims, addStandIn: (tx: UserTx) => Promise<unknown>, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  let out: { value: T } | undefined;
  try {
    await withUser(db, claims, async (tx) => {
      try {
        await tx.execute(sql`select set_config('lock_timeout', '5s', true)`);
        await addStandIn(tx);
      } catch (error) {
        throw new StandInFailed("The preview's stand-in couldn't be added", { cause: error });
      }
      // No longer the person: the portal's functions run as they do for a member (request.jwt.claim.sub is auth.uid()).
      await tx.execute(
        sql`select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('request.jwt.claim.sub', '', true), set_config('role', 'app_service', true)`,
      );
      out = { value: await fn(tx) };
      throw ROLLED_BACK;
    });
  } catch (error) {
    if (error !== ROLLED_BACK) throw error;
  }
  return out!.value;
}

/** Cheap connectivity check for health endpoints (touches no tables). */
export async function pingDatabase(db: Database = getDatabase()): Promise<void> {
  await db.execute(sql`select 1`);
}
