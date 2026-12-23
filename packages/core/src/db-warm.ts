import { getDatabase, poolMax, type Database, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { getSubAccountAccess } from "./tenancy";

/**
 * Keeps the pooler's database connections warm (docs/ARCHITECTURE.md "Warm pooler connections").
 *
 * Supabase's pooler hands each transaction one of a few server connections and opens new ones when it needs more. The
 * first query on a new one is slow: Postgres loads its table and function details and plans the access helpers' queries
 * again (the account lookup that opens every page took ~95-115 ms on a fresh connection, 3.7 ms on a warm one). The jobs
 * tick calls this every 5 minutes: it holds `count` transactions open at the same time, so each runs on a different server
 * connection, and runs the same account lookup and access helpers on each one.
 *
 * It runs as `authenticated` with the nil id, which is no one: no membership, agency or platform role has it, so row-level
 * security lets nothing through and every helper answers "no". It reads and writes nothing.
 *
 * It costs database time itself, though: six new connections a minute (sign-ins, type lookups and the helpers' first plans
 * included) took about a fifth of the small database's CPU in December, and kept six of the pooler's ~15 server
 * connections busy at the top of every minute, when the jobs start. So it warms few, less often, on connections the
 * server instance keeps anyway.
 */
export const WARM_NOBODY = "00000000-0000-0000-0000-000000000000";

/** Server connections warmed each time, at most the instance's own pool (DB_WARM_CONNECTIONS, 0–10; 0 turns it off). */
export const DEFAULT_WARM_CONNECTIONS = 2;

export function warmConnections(env: string | undefined = process.env.DB_WARM_CONNECTIONS): number {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) && n >= 0 && n <= 10 ? n : DEFAULT_WARM_CONNECTIONS;
}

/** The access checks every page in a client account runs, once each: plans and loads them on this connection. */
export async function warmQueries(tx: UserTx): Promise<void> {
  await tx.execute(
    sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: WARM_NOBODY, role: "authenticated" })}, true), set_config('request.jwt.claim.sub', ${WARM_NOBODY}, true), set_config('role', 'authenticated', true)`,
  );
  // The account lookup (requireSubAccount) with the same query text the pages send.
  await getSubAccountAccess(tx, WARM_NOBODY, WARM_NOBODY);
  // The helpers row-level security and the pages call, called directly (with no rows above, the lookup never runs them).
  await tx.execute(sql`select (select count(*) from app.my_permissions(${WARM_NOBODY}::uuid)),
    (select count(*) from app.sub_account_feature_states(${WARM_NOBODY}::uuid)),
    app.platform_sub_access(${WARM_NOBODY}::uuid), app.can(${WARM_NOBODY}::uuid, 'contacts.view'),
    app.has_module(${WARM_NOBODY}::uuid, 'contacts'), app.in_scope(${WARM_NOBODY}::uuid, 'contacts', null),
    app.data_scope(${WARM_NOBODY}::uuid), app.is_agency_member(${WARM_NOBODY}::uuid),
    app.has_sub_account_in_agency(${WARM_NOBODY}::uuid), app.is_platform_admin()`);
}

export type WarmResult = { connections: number; ms: number };

/**
 * Runs warmQueries on `count` server connections at once. Each transaction waits (up to `holdMs`) until all of them are
 * open before it runs the queries, so the pooler can't give two of them the same connection one after the other.
 */
export async function warmDatabase(db: Database, count: number, options: { holdMs?: number } = {}): Promise<WarmResult> {
  const started = Date.now();
  if (count < 1) return { connections: 0, ms: 0 };
  const holdMs = options.holdMs ?? 1500;
  let open = 0;
  let release!: () => void;
  const allOpen = new Promise<void>((resolve) => (release = resolve));
  const pids = await Promise.all(
    Array.from({ length: count }, () =>
      db
        .transaction(async (tx) => {
          const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
          if (++open === count) release();
          await Promise.race([allOpen, new Promise((resolve) => setTimeout(resolve, holdMs))]);
          await warmQueries(tx);
          return row?.pid ?? null;
        })
        .catch(() => null),
    ),
  );
  release();
  return { connections: new Set(pids.filter((p) => p !== null)).size, ms: Date.now() - started };
}

/** The tick's warm-up, on the instance's own pool: at most as many transactions at once as it has connections (DB_POOL_MAX). */
export async function warmPoolerConnections(db: Database = getDatabase(), count = warmConnections()): Promise<WarmResult | null> {
  if (count < 1) return null;
  return warmDatabase(db, Math.min(count, poolMax()));
}
