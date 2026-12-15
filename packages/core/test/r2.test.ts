import { describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileStore, limitLabel, libraryStorage, mediaFileUrl, MULTIPART, partCount, parseListing, parseParts, partsProblem, purgeOrphanR2Files, r2Client, r2Config, storedFileUrl, thumbnailSource, UPLOAD_LIMITS, type R2Client } from "../src";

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

  it("uploads big files in parts: starts, signs each part, lists what arrived, joins and drops", async () => {
    const key = `${SUB}/other/11111111-2222-4333-8444-555555555555.mp4`;
    const page = (parts: number[], next: number | null) =>
      `<ListPartsResult><IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextPartNumberMarker>${next}</NextPartNumberMarker>` : ""}${parts
        .map((n) => `<Part><PartNumber>${n}</PartNumber><ETag>&quot;e${n}&quot;</ETag><Size>${n === 3 ? 7 : 16}</Size></Part>`)
        .join("")}</ListPartsResult>`;
    let completed = "";
    const { f, calls } = fakeFetch((req) => {
      const u = new URL(req.url);
      if (req.method === "POST" && u.searchParams.has("uploads")) return new Response("<InitiateMultipartUploadResult><UploadId>up&amp;1</UploadId></InitiateMultipartUploadResult>");
      if (req.method === "GET" && u.searchParams.get("uploadId") === "gone") return new Response("<Error><Code>NoSuchUpload</Code></Error>", { status: 404 });
      if (req.method === "GET") return new Response(u.searchParams.get("part-number-marker") ? page([3], null) : page([2, 1], 2));
      if (req.method === "POST") return new Response(completed === "" ? "<CompleteMultipartUploadResult/>" : "<Error><Code>InvalidPart</Code></Error>");
      return new Response(null, { status: 204 });
    });
    const c = r2Client(cfg, f);

    expect(await c.startMultipart("media", key, { "content-type": "video/mp4", "cache-control": "public, max-age=31536000, immutable" })).toBe("up&1");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers.get("content-type")).toBe("video/mp4");
    expect((await calls[0]!.arrayBuffer()).byteLength).toBe(0);
    expect(calls[0]!.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);

    const part = new URL(await c.presignPart("media", key, "up&1", 2));
    expect(part.pathname).toBe(`/asr-library-public/${key}`);
    expect(part.searchParams.get("partNumber")).toBe("2");
    expect(part.searchParams.get("uploadId")).toBe("up&1");
    expect(part.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(part.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of [0, 10_001, 1.5]) await expect(c.presignPart("media", key, "up", bad)).rejects.toThrow("Bad part number");

    // Two pages, in order.
    const parts = await c.listParts("media", key, "up&1");
    expect(parts).toEqual([
      { partNumber: 1, etag: '"e1"', size: 16 },
      { partNumber: 2, etag: '"e2"', size: 16 },
      { partNumber: 3, etag: '"e3"', size: 7 },
    ]);
    expect(await c.listParts("media", key, "gone")).toBeNull();

    await c.completeMultipart("media", key, "up&1", parts!);
    const join = calls.find((r) => r.method === "POST" && new URL(r.url).searchParams.get("uploadId"))!;
    completed = await join.text();
    expect(completed).toBe(
      '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"e1"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"e2"</ETag></Part><Part><PartNumber>3</PartNumber><ETag>"e3"</ETag></Part></CompleteMultipartUpload>',
    );
    // S3 can answer 200 with an error in the body.
    await expect(c.completeMultipart("media", key, "up&1", parts!)).rejects.toThrow("complete failed");

    await c.abortMultipart("media", key, "up&1");
    expect(calls.at(-1)!.method).toBe("DELETE");
    expect(new URL(calls.at(-1)!.url).searchParams.get("uploadId")).toBe("up&1");
  });

  it("checks that the parts that arrived make the whole file", () => {
    const P = MULTIPART.partBytes;
    expect(MULTIPART.partBytes).toBeGreaterThanOrEqual(5 * 1024 * 1024);
    expect(partCount(1)).toBe(1);
    expect(partCount(P)).toBe(1);
    expect(partCount(P + 1)).toBe(2);
    expect(partCount(UPLOAD_LIMITS.r2.video)).toBeLessThanOrEqual(10_000);
    const size = 2 * P + 5;
    const good = [
      { partNumber: 1, size: P },
      { partNumber: 2, size: P },
      { partNumber: 3, size: 5 },
    ];
    expect(partsProblem(good, size)).toBeNull();
    expect(partsProblem(good.slice(0, 2), size)).toBe("1 part is missing");
    expect(partsProblem([good[0]!, good[2]!, { partNumber: 4, size: 5 }], size)).toBe("Part 2 is missing");
    expect(partsProblem([good[0]!, { partNumber: 2, size: P - 1 }, good[2]!], size)).toBe("Part 2 is the wrong size");
    expect(partsProblem(good, size + 1)).toBe("The parts don't add up to the file");
    expect(partsProblem([...good, { partNumber: 4, size: 1 }], size)).toBe("There are more parts than the file has");
    expect(parseParts("<ListPartsResult><Part><PartNumber>1</PartNumber><Size>3</Size></Part></ListPartsResult>").parts).toEqual([]);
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
