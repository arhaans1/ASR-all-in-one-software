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

/** Seconds a new connection may take to sign in (postgres.js waits 30 by default; a page's visitor doesn't). */
export const CONNECT_TIMEOUT = 10;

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
    connect_timeout: options.connectTimeout ?? CONNECT_TIMEOUT,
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

/** Limits the database itself keeps for one transaction (milliseconds): a statement, waiting for a lock, and silence from us. */
export type TxLimits = { statementMs: number; lockMs?: number; idleMs: number };

const limitMs = (env: string | undefined, fallback: number) => {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) && n >= 1000 && n <= 120_000 ? n : fallback;
};

/**
 * How long one statement may run, and how long a transaction may sit idle, for each kind of request. The database's own
 * limit is 2 minutes for a statement and none for an idle transaction, and Supabase's per-role limits only apply to a
 * login, not to a role assumed inside a transaction. So one slow page held one of the pooler's few server connections
 * long after its visitor had gone, and a server function that was stopped mid-transaction could hold it for good
 * (docs/ARCHITECTURE.md "Time limits"). DB_STATEMENT_TIMEOUT_MS, DB_ANON_STATEMENT_TIMEOUT_MS,
 * DB_SERVICE_STATEMENT_TIMEOUT_MS and DB_IDLE_TX_TIMEOUT_MS (1000-120000) change them.
 */
export function defaultLimits(kind: "user" | "anon" | "service", env: Record<string, string | undefined> = process.env): TxLimits {
  const idleMs = limitMs(env.DB_IDLE_TX_TIMEOUT_MS, 60_000);
  if (kind === "anon") return { statementMs: limitMs(env.DB_ANON_STATEMENT_TIMEOUT_MS, 10_000), idleMs };
  if (kind === "service") return { statementMs: limitMs(env.DB_SERVICE_STATEMENT_TIMEOUT_MS, 55_000), idleMs };
  return { statementMs: limitMs(env.DB_STATEMENT_TIMEOUT_MS, 30_000), idleMs };
}

/** The limits as more columns of the statement that sets the role: no round trip of their own, gone with the transaction. */
function limitColumns(limits: TxLimits) {
  const set = (name: string, ms: number) => sql.raw(`, set_config('${name}', '${Math.round(ms)}', true)`);
  return sql`${set("statement_timeout", limits.statementMs)}${set("idle_in_transaction_session_timeout", limits.idleMs)}${limits.lockMs === undefined ? sql`` : set("lock_timeout", limits.lockMs)}`;
}

const BUSY_CODES = new Set([
  // postgres.js: the connection couldn't be made, or was lost.
  "CONNECT_TIMEOUT", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE",
  // Postgres: too many connections, shutting down or starting up, and a statement or idle transaction over its limit.
  "53300", "57P01", "57P02", "57P03", "57014", "25P03",
]);
// Supabase's pooler reports its own trouble as XX000 with one of these in the message.
const BUSY_MESSAGE = /ECHECKOUTTIMEOUT|EMAXCONN|unable to check ?out connection|max clients? (?:connections? )?reached|authentication did not complete/i;

/**
 * Whether an error means the database is busy or out of reach for now (the pooler had no connection to give, the
 * connection was lost, a statement ran over its limit), not that the request was wrong. Trying again later may work, so
 * a route answers it with 503. Looks through `cause`: Drizzle wraps the driver's error.
 */
export function isDatabaseBusy(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === "string" && BUSY_CODES.has(code)) return true;
    // Drizzle's own message quotes the query and its values, so only the driver's error is read for words.
    if (typeof message === "string" && !message.startsWith("Failed query") && BUSY_MESSAGE.test(message)) return true;
  }
  return false;
}

/** What a page's error screen gets to know about a busy database (Next passes an error's `digest`, never its message). */
export const DATABASE_BUSY_DIGEST = "DATABASE_BUSY";

/** A transaction whose "database busy" failures carry DATABASE_BUSY_DIGEST. */
async function begin<T>(db: Database, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(fn);
  } catch (error) {
    if (isDatabaseBusy(error) && Object.isExtensible(error)) (error as { digest?: string }).digest ??= DATABASE_BUSY_DIGEST;
    throw error;
  }
}

/**
 * Run queries as a signed-in user, with Postgres row-level security enforced.
 *
 * This is how ALL user-facing reads and writes go through the database: it sets the same
 * JWT claims Supabase's own API would, then switches to the `authenticated` role, so
 * `auth.uid()` works in policies and nobody can read another tenant's rows even if app
 * code has a bug. The claims MUST come from a verified token, never from user input.
 *
 * `pageAccount`: the client account the work is about, when known. It only makes reads of big accounts faster (the policies
 * check that account once per query instead of once per row: app.module_accounts, migration 1533) and never opens anything,
 * so it may come from the address.
 */
export async function withUser<T>(db: Database, claims: UserClaims, fn: (tx: UserTx) => Promise<T>, pageAccount?: string): Promise<T> {
  if (!claims.sub) throw new Error("withUser: claims.sub is required");
  return begin(db, async (tx) => {
    // One statement (one round trip fewer): set_config('role', ..., true) is the same as SET LOCAL ROLE.
    // request.jwt.claim.sub holds the same id as the claims' "sub". auth.uid() reads it first, so it no longer parses the
    // claims JSON on every call. Row-level security calls auth.uid() for every row it checks, so this made each row
    // cost about twice as much. Nothing a person can call changes the claims inside this transaction: the one function
    // that does is app.resolve_api_token, which only anon can run (withAnon). packages/db/test/claim-sub.test.ts checks this.
    await tx.execute(
      sql`select set_config('request.jwt.claims', ${JSON.stringify({ ...claims, role: "authenticated" })}, true), set_config('request.jwt.claim.sub', ${claims.sub}, true), set_config('app.page_account', ${pageAccount ?? ""}, true), set_config('role', 'authenticated', true)${limitColumns(defaultLimits("user"))}`,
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
  return begin(db, async (tx) => {
    // One statement, as in withUser (set_config('role', ..., true) is SET LOCAL ROLE).
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"anon"}', true), set_config('role', 'anon', true)${limitColumns(defaultLimits("anon"))}`);
    return fn(tx);
  });
}

/**
 * Run trusted server-side steps as `app_service`: reading a client's encrypted payment keys,
 * recording checkouts and applying payment/billing events after a verified webhook or provider
 * check. Never call it with unverified input deciding what changes. No tables are readable.
 */
export async function withService<T>(db: Database, fn: (tx: UserTx) => Promise<T>, limits?: TxLimits): Promise<T> {
  return begin(db, async (tx) => {
    // One statement, as in withUser. Assuming app_service is still checked the same way: only logins granted it can.
    await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('role', 'app_service', true)${limitColumns(limits ?? defaultLimits("service"))}`);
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
    await begin(db, async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('role', 'app_service', true)${limitColumns(defaultLimits("service"))}`);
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
