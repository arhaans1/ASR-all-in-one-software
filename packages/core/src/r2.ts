import { AwsClient } from "aws4fetch";
import { opensInline, storedContentType } from "./file-types";
import { encodeKey, normalizeR2Base } from "./r2-public";

export * from "./r2-public";

/**
 * Cloudflare R2 for Library files (docs/R2.md), through its S3 API, signed with SigV4 (aws4fetch). Off until every
 * setting is there; then new Library uploads go to R2 and files already in Supabase Storage keep working from there.
 *
 * Two buckets: a public one for images and videos (served from R2_PUBLIC_URL, Cloudflare's CDN, no egress fees) and a
 * private one for documents (opened through short-lived signed links). The keys are used only on the server, after
 * the person's own checks (CLAUDE.md "Files in Storage"): the browser only ever gets a signed link for one file.
 *
 * Settings (Vercel environment variables): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_BUCKET,
 * R2_PRIVATE_BUCKET, NEXT_PUBLIC_R2_PUBLIC_URL (the public bucket's custom domain, e.g. https://files.example.com).
 * R2_ENDPOINT overrides the S3 address (tests).
 */
export type R2Config = {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBucket: string;
  privateBucket: string;
  publicUrl: string;
};

/** Which bucket: "media" (public images and videos) or "library" (private documents). */
export type R2Kind = "media" | "library";

/** The public bucket's address from the settings, or "" (server; the browser uses normalizeR2Base). */
export const r2PublicBase = (env: Record<string, string | undefined> = process.env) => normalizeR2Base(env.NEXT_PUBLIC_R2_PUBLIC_URL);

const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** The R2 settings, or null while any is missing or malformed (then everything stays on Supabase Storage). */
export function r2Config(env: Record<string, string | undefined> = process.env): R2Config | null {
  const account = env.R2_ACCOUNT_ID?.trim() ?? "";
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  const publicBucket = env.R2_PUBLIC_BUCKET?.trim() ?? "";
  const privateBucket = env.R2_PRIVATE_BUCKET?.trim() ?? "";
  const publicUrl = r2PublicBase(env);
  const endpoint = (env.R2_ENDPOINT?.trim() || (/^[a-f0-9]{32}$/i.test(account) ? `https://${account}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
  if (!endpoint || !accessKeyId || !secretAccessKey || !publicUrl) return null;
  if (!BUCKET_RE.test(publicBucket) || !BUCKET_RE.test(privateBucket) || publicBucket === privateBucket) return null;
  return { endpoint, accessKeyId, secretAccessKey, publicBucket, privateBucket, publicUrl };
}

/** A safe object key: the account's own folder, no empty, dot or dot-dot parts. */
export function isSafeKey(key: string): boolean {
  if (!key || key.length > 500 || key.startsWith("/")) return false;
  return key.split("/").every((p) => p && p !== "." && p !== ".." && !/[\\\u0000-\u001f]/.test(p));
}

export type R2Client = ReturnType<typeof r2Client>;

/** The headers a browser upload sends (signed, so exactly these): its type, and a year's cache (paths never change). */
export type R2UploadHeaders = { "content-type": string; "cache-control": string; "content-disposition"?: string };
export const r2UploadHeaders = (contentType: string): R2UploadHeaders => ({ "content-type": contentType, "cache-control": "public, max-age=31536000, immutable" });

/**
 * The headers of a file that goes up in parts (the server starts the upload, so it sets them; the browser sends none):
 * a type browsers don't show in place is kept as plain bytes that only download (packages/core/src/file-types.ts).
 */
export const r2FileHeaders = (mime: string): R2UploadHeaders => ({
  ...r2UploadHeaders(storedContentType(mime)),
  ...(opensInline(mime) ? {} : { "content-disposition": "attachment" }),
});

/** The S3 calls the app makes. `f`: fetch (tests pass a fake). */
export function r2Client(cfg: R2Config, f: typeof fetch = fetch) {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, service: "s3", region: "auto", retries: 0 });
  const bucketOf = (kind: R2Kind) => (kind === "media" ? cfg.publicBucket : cfg.privateBucket);
  const objectUrl = (kind: R2Kind, key: string) => {
    if (!isSafeKey(key)) throw new Error("Unsafe storage key");
    return `${cfg.endpoint}/${bucketOf(kind)}/${encodeKey(key)}`;
  };
  // Sent as a URL with the bytes, not as the signed Request: Next.js's fetch rebuilds a Request from its body stream,
  // which goes out chunked with no Content-Length, and R2 refuses a PUT without one (411 Length Required).
  const send = async (url: string, init: Omit<RequestInit, "body"> & { body?: Uint8Array<ArrayBuffer>; timeout?: number; stop?: AbortSignal }) => {
    const signed = await aws.sign(url, { method: init.method, headers: init.headers, body: init.body });
    const timeout = AbortSignal.timeout(init.timeout ?? 30_000);
    return f(signed.url, { method: signed.method, headers: signed.headers, body: init.body, signal: init.stop ? AbortSignal.any([init.stop, timeout]) : timeout });
  };
  const presign = async (url: string, method: "GET" | "PUT", seconds: number, headers?: Record<string, string>) => {
    const u = new URL(url);
    u.searchParams.set("X-Amz-Expires", String(Math.max(60, Math.min(Math.round(seconds), 7 * 24 * 3600))));
    const signed = await aws.sign(u.toString(), { method, headers, aws: { signQuery: true, allHeaders: true } });
    return signed.url;
  };

  return {
    /**
     * A one-time upload address for the browser (PUT the file with exactly this content type). Made only after the
     * person may add files to the account; the upload is checked again (headObject) before it is recorded.
     */
    presignPut: (kind: R2Kind, key: string, headers: R2UploadHeaders, seconds = 3600) => presign(objectUrl(kind, key), "PUT", seconds, headers),

    /** A short-lived link to read one file; `download` makes the browser save it under that name. */
    presignGet(kind: R2Kind, key: string, seconds = 600, download?: string) {
      const u = new URL(objectUrl(kind, key));
      if (download) u.searchParams.set("response-content-disposition", contentDisposition(download));
      return presign(u.toString(), "GET", seconds);
    },

    /** Stores a file the server has (images through the app, MCP imports, image copies). */
    async put(kind: R2Kind, key: string, data: Uint8Array, contentType: string, cacheControl = "public, max-age=31536000, immutable") {
      const res = await send(objectUrl(kind, key), { method: "PUT", headers: { ...r2FileHeaders(contentType), "cache-control": cacheControl }, body: data as Uint8Array<ArrayBuffer>, timeout: 120_000 });
      if (!res.ok) throw new Error(`R2 upload failed (${res.status})`);
      await res.body?.cancel().catch(() => undefined);
    },

    /** A file's size and type, or null when it isn't there. */
    async head(kind: R2Kind, key: string): Promise<{ size: number; type: string } | null> {
      const res = await send(objectUrl(kind, key), { method: "HEAD" });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 read failed (${res.status})`);
      return { size: Number(res.headers.get("content-length") ?? 0), type: (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() };
    },

    /** A file's bytes (null when it isn't there or is bigger than `max`). */
    async get(kind: R2Kind, key: string, max: number): Promise<Uint8Array | null> {
      const res = await send(objectUrl(kind, key), { method: "GET", timeout: 120_000 });
      if (res.status === 404) return (await res.body?.cancel().catch(() => undefined), null);
      if (!res.ok) throw new Error(`R2 read failed (${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > max) return (await res.body?.cancel().catch(() => undefined), null);
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.byteLength > max ? null : bytes;
    },

    /** Some of a file's bytes (`start` to `end`, both included), for looking inside a big file without reading it all. */
    async getRange(kind: R2Kind, key: string, start: number, end: number): Promise<Uint8Array> {
      const res = await send(objectUrl(kind, key), { method: "GET", headers: { range: `bytes=${start}-${end}` } });
      // Only a 206 is the part asked for: a 200 would be the whole file.
      if (res.status !== 206) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`R2 range read failed (${res.status})`);
      }
      return new Uint8Array(await res.arrayBuffer());
    },

    /**
     * Copies a file inside R2, from one bucket to the other (S3 CopyObject; the bytes stay in R2). Used for lesson
     * videos' private copies (packages/core/src/lesson-videos.ts). Throws when the source isn't there.
     */
    async copy(from: R2Kind, fromKey: string, to: R2Kind, toKey: string) {
      if (!isSafeKey(fromKey)) throw new Error("Unsafe storage key");
      const res = await send(objectUrl(to, toKey), { method: "PUT", headers: { "x-amz-copy-source": `/${bucketOf(from)}/${encodeKey(fromKey)}` }, timeout: 120_000 });
      const xml = await res.text();
      // S3 can answer 200 and still fail, with an <Error> in the body.
      if (!res.ok || /<Error>/.test(xml)) throw new Error(`R2 copy failed (${res.status})`);
    },

    /**
     * The same for a file over S3's 5 GB limit for one copy: in 1 GB parts, several at a time (UploadPartCopy; the bytes
     * still stay in R2). An unfinished copy is dropped.
     */
    async copyBig(from: R2Kind, fromKey: string, to: R2Kind, toKey: string, size: number, headers: R2UploadHeaders, partBytes = 1024 ** 3) {
      if (!isSafeKey(fromKey)) throw new Error("Unsafe storage key");
      const uploadId = await this.startMultipart(to, toKey, headers);
      const count = Math.ceil(size / partBytes);
      const parts: R2Part[] = [];
      let next = 1;
      const worker = async () => {
        while (next <= count) {
          const n = next++;
          const start = (n - 1) * partBytes;
          const end = Math.min(size, start + partBytes) - 1;
          const u = new URL(objectUrl(to, toKey));
          u.searchParams.set("partNumber", String(n));
          u.searchParams.set("uploadId", uploadId);
          const res = await send(u.toString(), { method: "PUT", headers: { "x-amz-copy-source": `/${bucketOf(from)}/${encodeKey(fromKey)}`, "x-amz-copy-source-range": `bytes=${start}-${end}` }, timeout: 240_000 });
          const xml = await res.text();
          const etag = xmlText(/<ETag>([\s\S]*?)<\/ETag>/.exec(xml)?.[1] ?? "");
          if (!res.ok || !etag) throw new Error(`R2 copy failed (${res.status})`);
          parts.push({ partNumber: n, etag, size: end - start + 1 });
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(8, count) }, worker));
        await this.completeMultipart(to, toKey, uploadId, parts.sort((a, b) => a.partNumber - b.partNumber));
      } catch (error) {
        await this.abortMultipart(to, toKey, uploadId).catch(() => undefined);
        throw error;
      }
    },

    /** Removes files (missing ones are fine). */
    async remove(kind: R2Kind, keys: string[]) {
      for (const key of keys) {
        const res = await send(objectUrl(kind, key), { method: "DELETE" });
        if (!res.ok && res.status !== 404) throw new Error(`R2 delete failed (${res.status})`);
        await res.body?.cancel().catch(() => undefined);
      }
    },

    // Multipart uploads (docs/R2.md "Big files in parts"): a big video goes up in parts straight from the browser, each
    // part on its own one-time address, so a dropped connection costs one part, not the whole file.

    /** Starts a multipart upload; the object gets these headers once it's complete. Returns the upload id. */
    async startMultipart(kind: R2Kind, key: string, headers: R2UploadHeaders): Promise<string> {
      const res = await send(`${objectUrl(kind, key)}?uploads`, { method: "POST", headers: { ...headers }, body: new Uint8Array(0) });
      const xml = await res.text();
      const id = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1];
      if (!res.ok || !id) throw new Error(`R2 multipart start failed (${res.status})`);
      return xmlText(id);
    },

    /** A one-time address for one part (PUT the part's bytes, no headers needed). */
    async presignPart(kind: R2Kind, key: string, uploadId: string, partNumber: number, seconds = 3600): Promise<string> {
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) throw new Error("Bad part number");
      const u = new URL(objectUrl(kind, key));
      u.searchParams.set("partNumber", String(partNumber));
      u.searchParams.set("uploadId", uploadId);
      return presign(u.toString(), "PUT", seconds);
    },

    /** Sends one part the server has (imports from a link or from Drive). Returns its ETag. */
    async uploadPart(kind: R2Kind, key: string, uploadId: string, partNumber: number, data: Uint8Array, stop?: AbortSignal): Promise<string> {
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) throw new Error("Bad part number");
      const u = new URL(objectUrl(kind, key));
      u.searchParams.set("partNumber", String(partNumber));
      u.searchParams.set("uploadId", uploadId);
      const res = await send(u.toString(), { method: "PUT", body: data as Uint8Array<ArrayBuffer>, timeout: 180_000, stop });
      await res.body?.cancel().catch(() => undefined);
      const etag = res.headers.get("etag");
      if (!res.ok || !etag) throw new Error(`R2 part upload failed (${res.status})`);
      return etag;
    },

    /** The parts that arrived so far (number, ETag, size), in order. Null when the upload isn't there (done or gone). */
    async listParts(kind: R2Kind, key: string, uploadId: string): Promise<R2Part[] | null> {
      const parts: R2Part[] = [];
      let marker = 0;
      for (;;) {
        const u = new URL(objectUrl(kind, key));
        u.searchParams.set("uploadId", uploadId);
        u.searchParams.set("max-parts", "1000");
        if (marker) u.searchParams.set("part-number-marker", String(marker));
        const res = await send(u.toString(), { method: "GET" });
        const xml = await res.text();
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`R2 list parts failed (${res.status})`);
        const page = parseParts(xml);
        parts.push(...page.parts);
        if (!page.next || page.next <= marker) break;
        marker = page.next;
      }
      return parts.sort((a, b) => a.partNumber - b.partNumber);
    },

    /** Joins the parts into the file. */
    async completeMultipart(kind: R2Kind, key: string, uploadId: string, parts: R2Part[]) {
      const u = new URL(objectUrl(kind, key));
      u.searchParams.set("uploadId", uploadId);
      const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${esc(p.etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const res = await send(u.toString(), { method: "POST", headers: { "content-type": "application/xml" }, body: new TextEncoder().encode(body) as Uint8Array<ArrayBuffer>, timeout: 120_000 });
      const xml = await res.text();
      // S3 can answer 200 and still fail, with an <Error> in the body.
      if (!res.ok || /<Error>/.test(xml)) throw new Error(`R2 multipart complete failed (${res.status})`);
    },

    /** Drops an unfinished upload and its parts (missing ones are fine). */
    async abortMultipart(kind: R2Kind, key: string, uploadId: string) {
      const u = new URL(objectUrl(kind, key));
      u.searchParams.set("uploadId", uploadId);
      const res = await send(u.toString(), { method: "DELETE" });
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok && res.status !== 404) throw new Error(`R2 multipart abort failed (${res.status})`);
    },

    /**
     * One page of a bucket's listing: with `delimiter`, the top folders (`prefixes`); otherwise the files under
     * `prefix`. `next` continues the listing.
     */
    async list(kind: R2Kind, opts: { prefix?: string; delimiter?: string; next?: string | null; max?: number } = {}) {
      const u = new URL(`${cfg.endpoint}/${bucketOf(kind)}`);
      u.searchParams.set("list-type", "2");
      u.searchParams.set("max-keys", String(Math.min(Math.max(opts.max ?? 1000, 1), 1000)));
      if (opts.prefix) u.searchParams.set("prefix", opts.prefix);
      if (opts.delimiter) u.searchParams.set("delimiter", opts.delimiter);
      if (opts.next) u.searchParams.set("continuation-token", opts.next);
      const res = await send(u.toString(), { method: "GET" });
      if (!res.ok) throw new Error(`R2 list failed (${res.status})`);
      return parseListing(await res.text());
    },
  };
}

/** S3's most parts in one upload. */
export const MAX_PARTS = 10_000;

/** A part of a multipart upload that arrived. */
export type R2Part = { partNumber: number; etag: string; size: number };

/** An S3 ListParts answer: the parts and where the next page starts (null: the last page). */
export function parseParts(xml: string): { parts: R2Part[]; next: number | null } {
  const parts = [...xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map((m) => ({
    partNumber: Number(/<PartNumber>(\d+)<\/PartNumber>/.exec(m[1]!)?.[1] ?? 0),
    etag: xmlText(/<ETag>([\s\S]*?)<\/ETag>/.exec(m[1]!)?.[1] ?? ""),
    size: Number(/<Size>(\d+)<\/Size>/.exec(m[1]!)?.[1] ?? 0),
  }));
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = truncated ? Number(/<NextPartNumberMarker>(\d+)<\/NextPartNumberMarker>/.exec(xml)?.[1] ?? 0) || null : null;
  return { parts: parts.filter((p) => p.partNumber > 0 && p.etag), next };
}

/** `attachment; filename=…` with a plain fallback and the UTF-8 name. */
export function contentDisposition(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_").slice(0, 150) || "file";
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name.slice(0, 150))}`;
}

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** An S3 ListObjectsV2 answer: files (key, size, last modified), top folders and the continuation token. */
export function parseListing(xml: string): { files: { key: string; size: number; modified: string }[]; prefixes: string[]; next: string | null } {
  const files = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((m) => ({
    key: xmlText(/<Key>([\s\S]*?)<\/Key>/.exec(m[1]!)?.[1] ?? ""),
    size: Number(/<Size>(\d+)<\/Size>/.exec(m[1]!)?.[1] ?? 0),
    modified: /<LastModified>([^<]+)<\/LastModified>/.exec(m[1]!)?.[1] ?? "",
  }));
  const prefixes = [...xml.matchAll(/<CommonPrefixes>\s*<Prefix>([\s\S]*?)<\/Prefix>\s*<\/CommonPrefixes>/g)].map((m) => xmlText(m[1]!));
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = truncated ? xmlText(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || null : null;
  return { files: files.filter((x) => x.key), prefixes, next };
}
