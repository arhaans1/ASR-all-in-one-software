/**
 * What keeps the Drive import worker moving (docs/DRIVE-IMPORT.md "When something goes wrong"): a shared allowance of
 * files and memory, a clock that ends a copy once no data moves, and which database errors are worth another try.
 */

/** A number of slots shared by everything that asks, first come first served. */
export class Slots {
  private used = 0;
  private queue: { n: number; go: () => void }[] = [];
  constructor(readonly total: number) {}
  get inUse() {
    return this.used;
  }

  /** Waits for `n` slots (at most all of them) and returns what gives them back. */
  async take(n = 1, signal?: AbortSignal): Promise<() => void> {
    const want = Math.max(1, Math.min(n, this.total));
    signal?.throwIfAborted();
    if (this.queue.length || this.used + want > this.total) {
      await new Promise<void>((resolve, reject) => {
        const entry = {
          n: want,
          go: () => {
            signal?.removeEventListener("abort", quit);
            resolve();
          },
        };
        const quit = () => {
          this.queue = this.queue.filter((e) => e !== entry);
          reject(signal!.reason as Error);
          // Whoever was behind a big ask may fit now.
          this.next();
        };
        signal?.addEventListener("abort", quit, { once: true });
        this.queue.push(entry);
      });
    } else this.used += want;
    let back = false;
    return () => {
      if (back) return;
      back = true;
      this.used -= want;
      this.next();
    };
  }

  private next() {
    for (let e = this.queue[0]; e && this.used + e.n <= this.total; e = this.queue[0]) {
      this.queue.shift();
      this.used += e.n;
      e.go();
    }
  }
}

/** No data moved for too long. */
export class Stalled extends Error {}

/** Bytes that count as progress: a connection that only trickles is as good as stuck. */
const REAL_PROGRESS = 64 * 1024;

/**
 * Watches one file: `signal` aborts once nothing moved for `ms`. A huge file may take hours as long as bytes keep coming,
 * and waiting for a slot that other files use doesn't count.
 */
export class StallClock {
  private at = Date.now();
  private bytes = 0;
  private busy = 0;
  private waiting = 0;
  private stop = new AbortController();
  private timer: ReturnType<typeof setInterval>;
  readonly signal = this.stop.signal;

  constructor(
    readonly ms: number,
    private onProgress: () => void = () => undefined,
  ) {
    this.timer = setInterval(
      () => {
        if (this.waiting && !this.busy) this.touch();
        else if (Date.now() - this.at > ms) this.stop.abort(new Stalled(`No data moved for ${ms >= 60_000 ? `${Math.round(ms / 6000) / 10} minutes` : `${Math.round(ms / 1000)} seconds`}`));
      },
      Math.max(5, Math.min(5000, ms / 5)),
    );
  }

  touch = () => {
    this.at = Date.now();
    this.bytes = 0;
    this.onProgress();
  };
  moved = (n: number) => {
    this.bytes += n;
    if (this.bytes >= REAL_PROGRESS) this.touch();
  };
  /** Runs `fn` holding `n` slots. They're given back only once it has really ended, so its memory is free again. */
  async holding<T>(slots: Slots | undefined, n: number, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    this.waiting++;
    let release: (() => void) | undefined;
    try {
      release = await slots?.take(n, signal);
    } finally {
      this.waiting--;
    }
    this.busy++;
    this.touch();
    try {
      const out = await fn();
      this.touch();
      return out;
    } finally {
      this.busy--;
      release?.();
    }
  }
  end() {
    clearInterval(this.timer);
  }
}

/** The promise, or the signal's reason as soon as it aborts, even if the promise never ends. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const quit = () => reject(signal.reason as Error);
    if (signal.aborted) return quit();
    signal.addEventListener("abort", quit, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", quit));
  });
}

/** The code of a database error, also when Drizzle wrapped it. */
export const pgCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code ?? (e as { cause?: { code?: string } } | null)?.cause?.code;

/** The code the worker's own time limit on a database call carries (services/drive-worker/src/db.ts). */
export const DB_TIMEOUT = "DB_TIMEOUT";

/** Too slow, restarting, full or cut off: the same call may well work in a moment. */
export function isDbHiccup(e: unknown): boolean {
  const code = pgCode(e) ?? "";
  // 08: connection, 53: out of resources, 57: cancelled or shutting down, 40: deadlock, 55P03: waited too long for a lock.
  return /^(08|53|57|40)...$/.test(code) || /^(CONNECT|CONNECTION)_/.test(code) || [DB_TIMEOUT, "55P03", "25P03", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(code);
}
