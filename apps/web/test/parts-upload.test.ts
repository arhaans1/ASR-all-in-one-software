import { describe, expect, it } from "vitest";
import { sendParts, type PartsApi } from "../src/lib/parts-upload";

// Big Library videos go to R2 in parts (docs/R2.md "Big files in parts"): a few at a time, each tried again after a
// dropped connection, and carrying on from the parts that arrived.

const file = (size: number) => new Blob([new Uint8Array(size).map((_, i) => i % 251)]);

/** A stand-in for the server and R2: records addresses asked for and parts that arrived. */
function stand(opts: { fail?: (n: number, attempt: number) => boolean; done?: { partNumber: number; size: number }[] | null } = {}) {
  const asked: number[][] = [];
  const arrived = new Map<number, Uint8Array>();
  const tries = new Map<number, number>();
  const waits: number[] = [];
  let running = 0;
  let most = 0;
  let serial = 0;
  const api: PartsApi = {
    urls: async (numbers) => {
      asked.push(numbers);
      return Object.fromEntries(numbers.map((n) => [n, `https://r2.test/part?n=${n}&v=${++serial}`]));
    },
    done: async () => (opts.done === undefined ? [] : opts.done),
    put: async (url, part, onLoaded) => {
      const n = Number(new URL(url).searchParams.get("n"));
      const attempt = (tries.get(n) ?? 0) + 1;
      tries.set(n, attempt);
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 1));
      onLoaded(part.size / 2);
      running--;
      if (opts.fail?.(n, attempt)) return false;
      arrived.set(n, new Uint8Array(await part.arrayBuffer()));
      return true;
    },
    wait: async (ms) => void waits.push(ms),
  };
  return { api, asked, arrived, tries, waits, most: () => most };
}

describe("uploads in parts", () => {
  it("sends every part, a few at a time, and the parts make the file", async () => {
    const f = file(10 * 7 + 3);
    const s = stand();
    const progress: number[] = [];
    expect(await sendParts(f, 10, s.api, { onProgress: (p) => progress.push(p) })).toBe("ok");
    expect([...s.arrived.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const joined = new Uint8Array(await new Blob([...[...s.arrived.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b as BlobPart)]).arrayBuffer());
    expect(joined).toEqual(new Uint8Array(await f.arrayBuffer()));
    expect(s.arrived.get(8)!.byteLength).toBe(3);
    expect(s.most()).toBe(3);
    // Addresses come in batches as the parts are reached, not one call per part.
    expect(s.asked.length).toBeLessThan(8);
    expect(progress.at(-1)).toBe(99);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1]!)).toBe(true);
  });

  it("tries a part again on a new address after a dropped connection, waiting longer each time", async () => {
    const s = stand({ fail: (n, attempt) => n === 2 && attempt < 3 });
    expect(await sendParts(file(35), 10, s.api)).toBe("ok");
    expect(s.tries.get(2)).toBe(3);
    expect(s.waits).toEqual([1000, 2000]);
    // The retries asked for part 2's address again.
    expect(s.asked.filter((b) => b.length === 1 && b[0] === 2)).toHaveLength(2);
  });

  it("gives up after five tries, so the person can choose the file again to carry on", async () => {
    const s = stand({ fail: (n) => n === 3 });
    expect(await sendParts(file(100), 10, s.api, { concurrency: 1 })).toBe("failed");
    expect(s.tries.get(3)).toBe(5);
    expect(s.waits).toEqual([1000, 2000, 4000, 8000]);
    // Parts after the failed one weren't sent.
    expect(s.arrived.has(4)).toBe(false);
  });

  it("carries on from the parts that arrived (only whole ones), or starts again if the upload is gone", async () => {
    const s = stand({
      done: [
        { partNumber: 1, size: 10 },
        { partNumber: 3, size: 10 },
        { partNumber: 4, size: 2 },
        { partNumber: 9, size: 10 },
      ],
    });
    const progress: number[] = [];
    expect(await sendParts(file(45), 10, s.api, { resume: true, onProgress: (p) => progress.push(p) })).toBe("ok");
    // Part 4 was cut short and is sent again; part 9 isn't in this file.
    expect([...s.arrived.keys()].sort()).toEqual([2, 4, 5]);
    expect(progress[0]).toBe(44);
    expect(await sendParts(file(45), 10, stand({ done: null }).api, { resume: true })).toBe("gone");
  });

  it("uses the addresses that came with the start, and sends a part again whose ETag isn't the one it remembers", async () => {
    const s = stand({ done: [1, 2, 3].map((partNumber) => ({ partNumber, size: 10, etag: `e${partNumber}` })) as never });
    const kept: [number, string][] = [];
    s.api.put = async (url) => (s.arrived.set(Number(new URL(url).searchParams.get("n")), new Uint8Array()), "new");
    const remembered = new Map([[1, "e1"], [2, "other"]]);
    expect(await sendParts(file(40), 10, s.api, { resume: true, remembered, urls: { 2: "https://r2.test/part?n=2", 4: "https://r2.test/part?n=4" }, onPart: (n, etag) => kept.push([n, etag]) })).toBe("ok");
    expect(kept).toEqual([[2, "new"], [4, "new"]]);
    expect(s.asked).toEqual([]);
  });

  it("stops at once when paused", async () => {
    const s = stand();
    let paused = false;
    expect(await sendParts(file(100), 10, s.api, { concurrency: 1, onPart: (n) => void (paused = n === 2), stopped: () => paused })).toBe("stopped");
    expect([...s.arrived.keys()]).toEqual([1, 2]);
  });
});
