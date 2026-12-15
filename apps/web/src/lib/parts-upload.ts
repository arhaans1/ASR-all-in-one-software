/**
 * Sends a big file in parts (docs/R2.md "Big files in parts"): a few parts at a time, each on its own one-time address,
 * each tried again after a dropped connection (waiting longer each time). Carrying on after a reload starts from the
 * parts that arrived. No browser APIs here (the caller passes them in), so it runs in tests.
 */

export type PartsApi = {
  /** One-time addresses for these parts. */
  urls: (partNumbers: number[]) => Promise<Record<number, string>>;
  /** The parts that arrived so far; null when the upload is gone (finished, or dropped after a week). */
  done: () => Promise<{ partNumber: number; size: number }[] | null>;
  /** Sends one part; `onLoaded` gets the bytes sent so far. True when it arrived. */
  put: (url: string, part: Blob, onLoaded: (bytes: number) => void) => Promise<boolean>;
  wait: (ms: number) => Promise<void>;
};

export type PartsResult = "ok" | "failed" | "gone";

const URL_BATCH = 20;

export async function sendParts(
  file: Blob,
  partSize: number,
  api: PartsApi,
  opts: { resume?: boolean; onProgress?: (percent: number) => void; concurrency?: number; attempts?: number } = {},
): Promise<PartsResult> {
  const count = Math.max(1, Math.ceil(file.size / partSize));
  const sizeOf = (n: number) => Math.min(partSize, file.size - (n - 1) * partSize);
  const arrived = new Set<number>();
  if (opts.resume) {
    const done = await api.done();
    if (!done) return "gone";
    for (const p of done) if (p.partNumber >= 1 && p.partNumber <= count && p.size === sizeOf(p.partNumber)) arrived.add(p.partNumber);
  }
  const todo = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !arrived.has(n));

  const sending = new Map<number, number>();
  let sent = [...arrived].reduce((sum, n) => sum + sizeOf(n), 0);
  const report = () => {
    let now = sent;
    for (const b of sending.values()) now += b;
    opts.onProgress?.(Math.min(99, Math.floor((now / file.size) * 100)));
  };
  report();

  // Addresses are fetched a batch at a time, as the parts are reached (each lasts an hour).
  const urls = new Map<number, string>();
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
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < todo.length) {
      const n = todo[next++]!;
      const part = file.slice((n - 1) * partSize, (n - 1) * partSize + sizeOf(n));
      let ok = false;
      for (let attempt = 1; attempt <= attempts && !failed; attempt++) {
        try {
          // A retry gets a new address: the old one may have run out while the connection was down.
          const url = await urlFor(n, attempt > 1);
          ok = await api.put(url, part, (bytes) => (sending.set(n, bytes), report()));
        } catch {
          ok = false;
        }
        sending.delete(n);
        if (ok) break;
        if (attempt < attempts) await api.wait(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
      }
      if (!ok) {
        failed = true;
        return;
      }
      sent += sizeOf(n);
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, todo.length) }, worker));
  return failed ? "failed" : "ok";
}
