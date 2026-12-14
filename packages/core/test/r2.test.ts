import { describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileStore, limitLabel, libraryStorage, mediaFileUrl, parseListing, purgeOrphanR2Files, r2Client, r2Config, storedFileUrl, thumbnailSource, UPLOAD_LIMITS, type R2Client } from "../src";

// docs/R2.md: Library files in Cloudflare R2, off until every setting is there.
const ENV = {
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_PUBLIC_BUCKET: "asr-library-public",
  R2_PRIVATE_BUCKET: "asr-library-private",
  NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.example.com/",
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
};
const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

/** A fetch that records each request and answers from `reply`. */
function fakeFetch(reply: (req: Request) => Response = () => new Response(null, { status: 200 })) {
  const calls: Request[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    calls.push(req);
    return reply(req);
  }) as typeof fetch;
  return { f, calls };
}

describe("R2 settings", () => {
  it("is off until all six settings are there and valid", () => {
    expect(r2Config({})).toBeNull();
    expect(libraryStorage({})).toBe("supabase");
    for (const key of Object.keys(ENV).filter((k) => k.startsWith("R2_") || k === "NEXT_PUBLIC_R2_PUBLIC_URL")) {
      expect(r2Config({ ...ENV, [key]: "" })).toBeNull();
    }
    expect(r2Config({ ...ENV, R2_PUBLIC_BUCKET: "Bad_Name" })).toBeNull();
    expect(r2Config({ ...ENV, R2_PRIVATE_BUCKET: ENV.R2_PUBLIC_BUCKET })).toBeNull();
    expect(r2Config({ ...ENV, NEXT_PUBLIC_R2_PUBLIC_URL: "http://files.example.com" })).toBeNull();
    const cfg = r2Config(ENV)!;
    expect(cfg.endpoint).toBe("https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");
    expect(cfg.publicUrl).toBe("https://files.example.com");
    expect(libraryStorage(ENV)).toBe("r2");
  });

  it("builds each file's address from where it's kept", () => {
    const path = `${SUB}/brand/logo one.png`;
    expect(mediaFileUrl({ path, storage: "r2" }, ENV)).toBe(`https://files.example.com/${SUB}/brand/logo%20one.png`);
    expect(mediaFileUrl({ path, storage: "supabase" }, ENV)).toContain("/storage/v1/object/public/media/");
    // R2 settings removed: falls back rather than inventing an address.
    expect(mediaFileUrl({ path, storage: "r2" }, {})).toContain("/storage/v1/object/public/media/");
    expect(limitLabel(UPLOAD_LIMITS.r2.video)).toBe("2 GB");
    expect(limitLabel(UPLOAD_LIMITS.supabase.video)).toBe("50 MB");
    expect(limitLabel(UPLOAD_LIMITS.r2.document)).toBe("100 MB");
  });
});

describe("R2 client", () => {
  const cfg = r2Config(ENV)!;

  it("signs a one-time upload address with the exact type and cache headers", async () => {
    const url = new URL(await r2Client(cfg).presignPut("media", `${SUB}/other/a b.mp4`, { "content-type": "video/mp4", "cache-control": "public, max-age=31536000, immutable" }));
    expect(url.origin).toBe(cfg.endpoint);
    expect(url.pathname).toBe(`/asr-library-public/${SUB}/other/a%20b.mp4`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("cache-control;content-type;host");
    expect(url.searchParams.get("X-Amz-Credential")).toMatch(/^test-access-key\/\d{8}\/auto\/s3\/aws4_request$/);
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.toString()).not.toContain("test-secret-key");
  });

  it("signs short read links for the private bucket, with a download name", async () => {
    const url = new URL(await r2Client(cfg).presignGet("library", `${SUB}/docs/x.pdf`, 600, 'Plan "v2".pdf'));
    expect(url.pathname).toBe(`/asr-library-private/${SUB}/docs/x.pdf`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("response-content-disposition")).toBe(`attachment; filename="Plan _v2_.pdf"; filename*=UTF-8''Plan%20%22v2%22.pdf`);
  });

  it("refuses unsafe keys", async () => {
    const c = r2Client(cfg, fakeFetch().f);
    for (const key of ["", "/abs", `${SUB}/../x`, `${SUB}//x`, `${SUB}/./x`]) await expect(c.head("media", key)).rejects.toThrow("Unsafe");
  });

  it("puts, heads, gets and removes with signed requests", async () => {
    const { f, calls } = fakeFetch((req) => {
      if (req.method === "HEAD") return req.url.endsWith("missing.mp4") ? new Response(null, { status: 404 }) : new Response(null, { headers: { "content-length": "1234", "content-type": "video/mp4; charset=binary" } });
      if (req.method === "GET") return new Response(new Uint8Array(10), { headers: { "content-length": "10" } });
      return new Response(null, { status: req.method === "DELETE" ? 204 : 200 });
    });
    const c = r2Client(cfg, f);
    await c.put("media", `${SUB}/brand/a.png`, new Uint8Array([1, 2]), "image/png");
    expect(calls[0]!.method).toBe("PUT");
    expect(calls[0]!.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=test-access-key\//);
    expect(calls[0]!.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await c.head("media", `${SUB}/other/a.mp4`)).toEqual({ size: 1234, type: "video/mp4" });
    expect(await c.head("media", `${SUB}/other/missing.mp4`)).toBeNull();
    expect((await c.get("library", `${SUB}/docs/a.pdf`, 100))!.byteLength).toBe(10);
    expect(await c.get("library", `${SUB}/docs/a.pdf`, 5)).toBeNull();
    await c.remove("media", [`${SUB}/a.png`, `${SUB}/b.png`]);
    expect(calls.filter((r) => r.method === "DELETE").map((r) => new URL(r.url).pathname)).toEqual([`/asr-library-public/${SUB}/a.png`, `/asr-library-public/${SUB}/b.png`]);
  });

  it("sends a file's length, even through Next.js's fetch (R2 refuses a PUT without one: 411)", async () => {
    // A stand-in for R2: a PUT must say how long it is, and the bytes must match.
    const seen: { length: string | undefined; chunked: boolean; bytes: number }[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const bytes = Buffer.concat(chunks).byteLength;
        seen.push({ length: req.headers["content-length"], chunked: /chunked/i.test(req.headers["transfer-encoding"] ?? ""), bytes });
        res.statusCode = req.method === "PUT" && !req.headers["content-length"] ? 411 : 200;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // Like Next.js's patched fetch: a Request input is rebuilt from its body stream (patch-fetch.js, doOriginalFetch).
      const nextLikeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (input instanceof Request) {
          return fetch(new Request(input.url, { method: input.method, headers: input.headers, body: input.body, duplex: "half", signal: init?.signal } as RequestInit));
        }
        return fetch(input, init);
      }) as typeof fetch;
      const c = r2Client(r2Config({ ...ENV, R2_ENDPOINT: endpoint })!, nextLikeFetch);
      const jpg = new Uint8Array(4321).fill(7);
      await c.put("media", `${SUB}/09 Onboarding/asr-onboarding-poster.jpg`, jpg, "image/jpeg");
      expect(seen).toEqual([{ length: "4321", chunked: false, bytes: 4321 }]);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("reads S3 listings", () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>${SUB}/a&amp;b.png</Key><Size>12</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents><CommonPrefixes><Prefix>${SUB}/</Prefix></CommonPrefixes><NextContinuationToken>tok=1</NextContinuationToken></ListBucketResult>`;
    expect(parseListing(xml)).toEqual({ files: [{ key: `${SUB}/a&b.png`, size: 12, modified: "2026-01-01T00:00:00.000Z" }], prefixes: [`${SUB}/`], next: "tok=1" });
    expect(parseListing("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")).toEqual({ files: [], prefixes: [], next: null });
  });
});

describe("server store (AI connector)", () => {
  it("uses R2 when set up, Supabase Storage otherwise, and the right address for older files", async () => {
    const { f, calls } = fakeFetch();
    const r2 = fileStore("media", "r2", ENV, f);
    expect(r2.storage).toBe("r2");
    await r2.put(`${SUB}/brand/x.png`, Buffer.from([1]), "image/png");
    expect(new URL(calls[0]!.url).host).toBe("0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");
    expect(r2.publicUrl(`${SUB}/brand/x.png`)).toBe(`https://files.example.com/${SUB}/brand/x.png`);
    expect(storedFileUrl(r2, { path: `${SUB}/brand/old.png`, storage: "supabase" })).toContain("/storage/v1/object/public/media/");
    expect(fileStore("media", "r2", {}, f).storage).toBe("supabase");
    expect(fileStore("library", "supabase", ENV, f).storage).toBe("supabase");
  });
});

describe("thumbnails of R2 images", () => {
  it("previews only the public bucket's own files", () => {
    const base = "https://files.example.com";
    expect(thumbnailSource("https://proj.supabase.co", `${base}/${SUB}/brand/a.png`, base)).toBe(`${base}/${SUB}/brand/a.png`);
    expect(thumbnailSource("https://proj.supabase.co", `${base}/${SUB}/brand/a.png`, "")).toBeNull();
    expect(thumbnailSource("https://proj.supabase.co", `${base}/${SUB}/brand/a.png?x=1`, base)).toBeNull();
    expect(thumbnailSource("https://proj.supabase.co", `${base}/${SUB}/%2e%2e/a.png`, base)).toBeNull();
    expect(thumbnailSource("https://proj.supabase.co", `${base}/a.png`, base)).toBeNull();
    expect(thumbnailSource("https://proj.supabase.co", `https://files.example.com.evil.com/${SUB}/a.png`, base)).toBeNull();
  });
});

describe("purging R2 files of deleted places", () => {
  it("removes old files under top folders the database says are gone", async () => {
    const gone = "11111111-2222-4333-8444-555555555555";
    const removed: string[] = [];
    const old = "2020-01-01T00:00:00.000Z";
    const fake = {
      list: async (kind: string, opts: { prefix?: string; delimiter?: string }) => {
        if (opts.delimiter) return { files: [], prefixes: kind === "media" ? [`${SUB}/`, `${gone}/`, "not-an-id/"] : [], next: null };
        return { files: [{ key: `${opts.prefix}a.png`, size: 1, modified: old }, { key: `${opts.prefix}new.png`, size: 1, modified: new Date().toISOString() }], prefixes: [], next: null };
      },
      remove: async (_kind: string, keys: string[]) => void removed.push(...keys),
    } as unknown as R2Client;
    let asked: string | null = null;
    const run = (async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        execute: async (q: { queryChunks?: unknown[] }) => {
          asked = JSON.stringify(q);
          return [{ id: gone }];
        },
      })) as never;
    expect(await purgeOrphanR2Files(run, fake)).toBe(1);
    expect(removed).toEqual([`${gone}/a.png`]);
    expect(asked).toContain(gone);
    expect(asked).not.toContain("not-an-id");
    expect(await purgeOrphanR2Files(run, null)).toBe(0);
  });
});
