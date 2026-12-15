import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { r2Client, r2Config } from "@asr/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Library images the app stores on R2 (packages/core/src/r2.ts `put`) go out through Next.js's own patched fetch
// while a request is being served. On 14 Dec they came back "R2 upload failed (411)": Next rebuilt the signed
// Request from its body stream, which went out chunked with no Content-Length, and R2 refuses such a PUT (411
// Length Required). This runs the put through the installed Next.js's real fetch patch, inside a request's work
// store, against a stand-in that answers like R2.
const require = createRequire(import.meta.url);
// Next's server sets this up before anything else loads (next/dist/server/node-environment).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
const { createPatchedFetcher } = require("next/dist/server/lib/patch-fetch") as { createPatchedFetcher: (f: typeof fetch, s: unknown) => typeof fetch };
const { workAsyncStorage } = require("next/dist/server/app-render/work-async-storage.external") as { workAsyncStorage: { run: <T>(store: unknown, fn: () => T) => T } };
const { workUnitAsyncStorage } = require("next/dist/server/app-render/work-unit-async-storage.external") as { workUnitAsyncStorage: unknown };

const SUB = "11111111-2222-4333-8444-555555555555";
const ENV = {
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "key",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_PUBLIC_BUCKET: "asr-library-public",
  R2_PRIVATE_BUCKET: "asr-library-private",
  NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.example.com",
};

/** What a request handler's work store looks like to the fetch patch (a server action on the Library page). */
const workStore = () => ({
  page: "/s/[subAccountId]/media/page",
  route: "/s/[subAccountId]/media",
  isStaticGeneration: false,
  isDraftMode: false,
  fetchCache: undefined,
  forceDynamic: true,
  nextFetchId: 1,
  pendingRevalidates: {},
  pendingRevalidateWrites: [],
  fetchMetrics: [],
});

let server: http.Server;
let endpoint = "";
const seen: { method: string; length: string | undefined; chunked: boolean; bytes: number }[] = [];

beforeAll(async () => {
  // Like R2: a PUT must say how long it is.
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method!, length: req.headers["content-length"], chunked: /chunked/i.test(req.headers["transfer-encoding"] ?? ""), bytes: Buffer.concat(chunks).byteLength });
      res.statusCode = (req.method === "PUT" || req.method === "POST") && !req.headers["content-length"] ? 411 : 200;
      // Multipart starts and joins answer in XML.
      res.end(
        req.method === "POST" ? (req.url!.endsWith("?uploads") ? "<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>" : "<CompleteMultipartUploadResult/>") : "",
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const nextFetch = () => createPatchedFetcher(fetch, { workAsyncStorage, workUnitAsyncStorage });

describe("R2 uploads through Next.js's fetch", () => {
  it("sends the file's length, so R2 accepts it (no 411)", async () => {
    seen.length = 0;
    const c = r2Client(r2Config({ ...ENV, R2_ENDPOINT: endpoint })!, nextFetch());
    const jpg = new Uint8Array(153_659).fill(9);
    await workAsyncStorage.run(workStore(), () => c.put("media", `${SUB}/09 Onboarding/banner.jpg`, jpg, "image/jpeg"));
    expect(seen).toEqual([{ method: "PUT", length: "153659", chunked: false, bytes: 153_659 }]);
  });

  it('starts and joins uploads in parts with a length too (docs/R2.md "Big files in parts")', async () => {
    seen.length = 0;
    const c = r2Client(r2Config({ ...ENV, R2_ENDPOINT: endpoint })!, nextFetch());
    const key = `${SUB}/other/11111111-2222-4333-8444-555555555555.mp4`;
    const id = await workAsyncStorage.run(workStore(), () => c.startMultipart("media", key, { "content-type": "video/mp4", "cache-control": "public, max-age=31536000, immutable" }));
    expect(id).toBe("u1");
    await workAsyncStorage.run(workStore(), () => c.completeMultipart("media", key, id, [{ partNumber: 1, etag: '"e1"', size: 5 }]));
    expect(seen.map((r) => ({ method: r.method, length: r.length, chunked: r.chunked }))).toEqual([
      { method: "POST", length: "0", chunked: false },
      { method: "POST", length: String(seen[1]!.bytes), chunked: false },
    ]);
    expect(seen[1]!.bytes).toBeGreaterThan(50);
  });

  it("reproduces the 14 Dec failure: a signed Request through the same fetch goes out chunked and gets 411", async () => {
    seen.length = 0;
    // What r2.ts sent before #820: aws4fetch's signed Request, with the bytes inside it.
    const signed = new Request(`${endpoint}/asr-library-public/${SUB}/a.jpg`, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: new Uint8Array(4321).fill(7) });
    const res = await workAsyncStorage.run(workStore(), () => nextFetch()(signed));
    expect(res.status).toBe(411);
    expect(seen[0]).toMatchObject({ method: "PUT", length: undefined, chunked: true });
  });
});
