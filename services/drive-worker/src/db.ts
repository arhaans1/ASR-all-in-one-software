/**
 * The worker's database connections. A reply that never comes (the database restarted, the network dropped the
 * connection without a word) would otherwise be waited for forever, with every later query queued behind it. Every piece
 * of work here ends within its time limit, waiting in line included, and the connections are then replaced.
 */
import { DB_TIMEOUT, isDbHiccup } from "@asr/core";
import { createDatabase, withService, type Database, type TxLimits, type UserTx } from "@asr/db";

export class DbTimeout extends Error {
  readonly code = DB_TIMEOUT;
  constructor(ms: number) {
    super(`The database didn't answer within ${Math.round(ms / 100) / 10} seconds`);
  }
}

export type WorkerDb = {
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  /** When the database last answered. */
  answeredAt: () => number;
  close: () => Promise<void>;
};

/** The database ends a statement first (its transaction undone and its locks gone); our own limit is the backstop. */
export const DB_LIMITS: TxLimits = { statementMs: 60_000, lockMs: 20_000, idleMs: 30_000 };

export function workerDb(url: string, opts: { max: number; timeoutMs?: number; limits?: TxLimits; log?: (m: string) => void }): WorkerDb {
  const timeoutMs = opts.timeoutMs ?? 75_000;
  const open = () => createDatabase(url, { max: opts.max, keepAlive: 15, connectTimeout: 15 });
  let pool = open();
  let answeredAt = Date.now();
  let closed = false;
  // timeout 0: closes the sockets now and ends whatever was waiting on them with an error, instead of waiting for it.
  const drop = (old: Database) => old.$client.end({ timeout: 0 }).catch(() => undefined);
  const renew = (old: Database) => {
    // Several calls time out together: the first one replaces the pool for all of them.
    if (old !== pool || closed) return;
    pool = open();
    opts.log?.("the database stopped answering: new connections");
    void drop(old);
  };
  return {
    async run(fn) {
      const db = pool;
      const work = withService(db, fn, opts.limits ?? DB_LIMITS);
      // Whatever comes of it after the limit is no one's any more.
      work.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const out = await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new DbTimeout(timeoutMs)), timeoutMs)))]);
        answeredAt = Date.now();
        return out;
      } catch (error) {
        if (error instanceof DbTimeout) renew(db);
        // Another call's limit just closed the connections this one was waiting on: the same silence, a moment early.
        else if (db !== pool && isDbHiccup(error)) throw new DbTimeout(timeoutMs);
        // A refusal is an answer too. (A closed connection is opened again by the pool itself.)
        else if (!isDbHiccup(error)) answeredAt = Date.now();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    answeredAt: () => answeredAt,
    async close() {
      closed = true;
      await drop(pool);
    },
  };
}
