/**
 * Sends a file in parts (docs/R2.md "Big files in parts"): a few parts at a time, each on its own one-time address,
 * each tried again after a dropped connection (waiting longer each time). Carrying on after a reload starts from the
 * parts that arrived. No browser APIs here (the caller passes them in), so it runs in tests.
 */

export type PartsApi = {
  /** One-time addresses for these parts. */
  urls: (partNumbers: number[]) => Promise<Record<number, string>>;
  /** The parts that arrived so far; null when the upload is gone (dropped after a week). */
  done: () => Promise<{ partNumber: number; size: number; etag?: string }[] | null>;
  /** Sends one part; `onLoaded` gets the bytes sent so far. Its ETag ("" when it can't be read), or false when it didn't arrive. */
  put: (url: string, part: Blob, onLoaded: (bytes: number) => void) => Promise<string | boolean>;
  wait: (ms: number) => Promise<void>;
};

/** "stopped": paused or cancelled; "failed": the connection dropped for good; "gone": the upload has to start again. */
export type PartsResult = "ok" | "failed" | "gone" | "stopped";

const URL_BATCH = 20;

export async function sendParts(
  file: Blob,
  partSize: number,
  api: PartsApi,
  opts: {
    resume?: boolean;
    /** The parts this browser remembers sending (their ETags): one the server has with another ETag is sent again. */
    remembered?: ReadonlyMap<number, string>;
    /** Addresses that came with the start. */
    urls?: Record<number, string>;
    onProgress?: (percent: number, bytes: number) => void;
    /** A part arrived. */
    onPart?: (partNumber: number, etag: string) => void;
    stopped?: () => boolean;
    concurrency?: number;
    attempts?: number;
  } = {},
): Promise<PartsResult> {
  const count = Math.max(1, Math.ceil(file.size / partSize));
  const sizeOf = (n: number) => Math.min(partSize, file.size - (n - 1) * partSize);
  const arrived = new Set<number>();
  if (opts.resume) {
    const done = await api.done();
    if (!done) return "gone";
    for (const p of done) {
      const known = opts.remembered?.get(p.partNumber);
      if (p.partNumber >= 1 && p.partNumber <= count && p.size === sizeOf(p.partNumber) && (!known || !p.etag || known === p.etag)) arrived.add(p.partNumber);
    }
  }
  const todo = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !arrived.has(n));

  const sending = new Map<number, number>();
  let sent = [...arrived].reduce((sum, n) => sum + sizeOf(n), 0);
  const report = () => {
    let now = sent;
    for (const b of sending.values()) now += b;
    now = Math.min(now, file.size);
    opts.onProgress?.(Math.min(99, Math.floor((now / file.size) * 100)), now);
  };
  report();

  // Addresses are fetched a batch at a time, as the parts are reached (each lasts an hour).
  const urls = new Map<number, string>(Object.entries(opts.urls ?? {}).map(([n, url]) => [Number(n), url]));
  const urlFor = async (n: number, fresh: boolean) => {
    if (fresh || !urls.has(n)) {
      const batch = fresh ? [n] : todo.slice(todo.indexOf(n), todo.indexOf(n) + URL_BATCH).filter((m) => !urls.has(m) || m === n);
      for (const [k, v] of Object.entries(await api.urls(batch))) urls.set(Number(k), v);
    }
    const url = urls.get(n);
    if (!url) throw new Error("no address");
    return url;
  };

  const attempts = opts.attempts ?? 5;
  const stopped = () => opts.stopped?.() ?? false;
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && !stopped() && next < todo.length) {
      const n = todo[next++]!;
      const part = file.slice((n - 1) * partSize, (n - 1) * partSize + sizeOf(n));
      let ok: string | boolean = false;
      for (let attempt = 1; attempt <= attempts && !failed && !stopped(); attempt++) {
        try {
          // A retry gets a new address: the old one may have run out while the connection was down.
          const url = await urlFor(n, attempt > 1);
          ok = stopped() ? false : await api.put(url, part, (bytes) => (sending.set(n, bytes), report()));
        } catch {
          ok = false;
        }
        sending.delete(n);
        if (ok !== false) break;
        if (attempt < attempts && !stopped()) await api.wait(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
      }
      if (ok === false) {
        failed = true;
        return;
      }
      sent += sizeOf(n);
      opts.onPart?.(n, typeof ok === "string" ? ok : "");
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, todo.length) }, worker));
  if (stopped()) return "stopped";
  return failed ? "failed" : "ok";
}
