import type { UserTx } from "@asr/db";
import { describe, expect, it } from "vitest";
import { purgeOrphanFiles, storageRemover } from "../src/account-lifecycle";

const runWith = (rows: { bucket_id: string; name: string }[], seen: unknown[] = []) =>
  (async <T>(fn: (tx: UserTx) => Promise<T>) => fn({ execute: async (q: unknown) => (seen.push(q), rows) } as unknown as UserTx)) as <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

describe("purgeOrphanFiles", () => {
  it("deletes the listed files per bucket, 100 paths a request", async () => {
    const rows = [
      ...Array.from({ length: 150 }, (_, i) => ({ bucket_id: "media", name: `11111111-1111-1111-1111-111111111111/a/${i}.png` })),
      { bucket_id: "attachments", name: "22222222-2222-2222-2222-222222222222/x.pdf" },
    ];
    const calls: [string, string[]][] = [];
    const n = await purgeOrphanFiles(runWith(rows), async (bucket, paths) => void calls.push([bucket, paths]));
    expect(n).toBe(151);
    expect(calls.map(([b, p]) => [b, p.length])).toEqual([["media", 100], ["media", 50], ["attachments", 1]]);
  });

  it("does nothing without the server key, and a Storage error stops the run", async () => {
    expect(storageRemover({})).toBeNull();
    expect(await purgeOrphanFiles(runWith([{ bucket_id: "media", name: "x" }]), null)).toBe(0);
    await expect(purgeOrphanFiles(runWith([{ bucket_id: "media", name: "x" }]), async () => { throw new Error("Storage delete failed (500)"); })).rejects.toThrow("500");
  });

  it("calls the Storage API's bulk delete with the server key", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => (seen.push({ url, init }), new Response("[]"))) as unknown as typeof fetch;
    const remove = storageRemover({ NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co/", SUPABASE_SECRET_KEY: "sk_test" }, f)!;
    await remove("doc-images", ["a/b.png"]);
    expect(seen[0]!.url).toBe("https://x.supabase.co/storage/v1/object/doc-images");
    expect(seen[0]!.init.method).toBe("DELETE");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ prefixes: ["a/b.png"] });
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer sk_test");
  });
});
