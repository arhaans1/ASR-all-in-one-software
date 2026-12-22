import { createHash, randomUUID } from "node:crypto";

/**
 * Cloudflare R2's S3 API in memory, as strict as the real one where it matters: parts of 5 MB or more except the last
 * (`minPart`), every middle part the same size, ETags checked on complete, 404 for uploads that are gone.
 */
export type FakeObject = { data: Buffer; headers: Record<string, string> };
type Upload = { key: string; headers: Record<string, string>; parts: Map<number, Buffer> };
export type FakeAnswer = { status: number; headers?: Record<string, string>; body?: Buffer | string };

export const FAKE_R2_ENV = {
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "key",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_PUBLIC_BUCKET: "asr-public",
  R2_PRIVATE_BUCKET: "asr-private",
  NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.example.test",
} as const;

const etagOf = (b: Buffer) => `"${createHash("md5").update(b).digest("hex")}"`;
const error = (status: number, code: string): FakeAnswer => ({ status, headers: { "content-type": "application/xml" }, body: `<Error><Code>${code}</Code></Error>` });
const KEPT = ["content-type", "content-disposition", "cache-control"];
const kept = (h: Headers) => Object.fromEntries(KEPT.flatMap((k) => (h.get(k) ? [[k, h.get(k)!]] : [])));

export class FakeR2 {
  objects = new Map<string, FakeObject>();
  uploads = new Map<string, Upload>();
  /** Every request, "PUT /bucket/key?partNumber=1". */
  calls: string[] = [];
  /** Return an answer to break a call (a dropped part, a 500). */
  intercept?: (method: string, url: URL) => FakeAnswer | null | undefined;
  constructor(readonly minPart = 5 * 1024 * 1024) {}

  async handle(method: string, href: string, headers: Headers, body: Buffer): Promise<FakeAnswer> {
    const url = new URL(href);
    this.calls.push(`${method} ${url.pathname}${url.searchParams.has("partNumber") ? `?partNumber=${url.searchParams.get("partNumber")}` : url.searchParams.has("uploads") ? "?uploads" : ""}`);
    const broken = this.intercept?.(method, url);
    if (broken) return broken;
    const signed = headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256") || url.searchParams.has("X-Amz-Signature");
    if (!signed) return error(403, "AccessDenied");
    const path = decodeURIComponent(url.pathname);
    const uploadId = url.searchParams.get("uploadId");
    const partNumber = Number(url.searchParams.get("partNumber") ?? 0);

    if (method === "POST" && url.searchParams.has("uploads")) {
      const id = `up<&${randomUUID()}`;
      this.uploads.set(id, { key: path, headers: kept(headers), parts: new Map() });
      return { status: 200, body: `<InitiateMultipartUploadResult><UploadId>${id.replace("&", "&amp;").replace("<", "&lt;")}</UploadId></InitiateMultipartUploadResult>` };
    }
    if (uploadId) {
      const up = this.uploads.get(uploadId);
      if (!up || up.key !== path) return error(404, "NoSuchUpload");
      if (method === "PUT") {
        const from = headers.get("x-amz-copy-source");
        const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("x-amz-copy-source-range") ?? "");
        const source = from ? this.objects.get(decodeURIComponent(from)) : null;
        if (from && (!source || !range)) return error(404, "NoSuchKey");
        const data = source ? source.data.subarray(Number(range![1]), Number(range![2]) + 1) : body;
        up.parts.set(partNumber, Buffer.from(data));
        return from ? { status: 200, body: `<CopyPartResult><ETag>${etagOf(Buffer.from(data)).replace(/"/g, "&quot;")}</ETag></CopyPartResult>` } : { status: 200, headers: { etag: etagOf(data as Buffer) } };
      }
      if (method === "GET") {
        const max = Number(url.searchParams.get("max-parts") ?? 1000);
        const after = Number(url.searchParams.get("part-number-marker") ?? 0);
        const all = [...up.parts].sort((a, b) => a[0] - b[0]).filter(([n]) => n > after);
        const page = all.slice(0, max);
        const more = all.length > page.length;
        return {
          status: 200,
          body: `<ListPartsResult>${page.map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><ETag>${etagOf(b).replace(/"/g, "&quot;")}</ETag><Size>${b.length}</Size></Part>`).join("")}<IsTruncated>${more}</IsTruncated>${more ? `<NextPartNumberMarker>${page.at(-1)![0]}</NextPartNumberMarker>` : ""}</ListPartsResult>`,
        };
      }
      if (method === "DELETE") return this.uploads.delete(uploadId), { status: 204 };
      if (method === "POST") {
        const list = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag>/g)].map((m) => ({ n: Number(m[1]), etag: m[2]!.replace(/&quot;/g, '"') }));
        const parts = list.map(({ n, etag }) => ({ data: up.parts.get(n), etag }));
        if (!parts.length || parts.some((p) => !p.data || etagOf(p.data) !== p.etag)) return error(400, "InvalidPart");
        const sizes = parts.map((p) => p.data!.length);
        if (sizes.slice(0, -1).some((s) => s < this.minPart || s !== sizes[0])) return error(400, "EntityTooSmall");
        this.objects.set(path, { data: Buffer.concat(parts.map((p) => p.data!)), headers: up.headers });
        this.uploads.delete(uploadId);
        return { status: 200, body: "<CompleteMultipartUploadResult/>" };
      }
    }
    if (method === "PUT") {
      const from = headers.get("x-amz-copy-source");
      if (from) {
        const source = this.objects.get(decodeURIComponent(from));
        if (!source) return error(404, "NoSuchKey");
        this.objects.set(path, { ...source });
        return { status: 200, body: "<CopyObjectResult/>" };
      }
      this.objects.set(path, { data: Buffer.from(body), headers: kept(headers) });
      return { status: 200, headers: { etag: etagOf(body) } };
    }
    if (method === "GET" && url.searchParams.get("list-type")) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const bucket = path.replace(/\/$/, "");
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}`)).map((k) => k.slice(bucket.length + 1));
      if (url.searchParams.get("delimiter")) return { status: 200, body: `<ListBucketResult>${[...new Set(keys.map((k) => `${k.split("/")[0]}/`))].map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join("")}</ListBucketResult>` };
      return { status: 200, body: `<ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key><Size>1</Size><LastModified>2020-01-01T00:00:00Z</LastModified></Contents>`).join("")}</ListBucketResult>` };
    }
    if (method === "DELETE") return this.objects.delete(path), { status: 204 };
    const o = this.objects.get(path);
    if (!o) return error(404, "NoSuchKey");
    const disposition = url.searchParams.get("response-content-disposition");
    const h: Record<string, string> = { "content-type": "application/octet-stream", "accept-ranges": "bytes", ...o.headers, ...(disposition ? { "content-disposition": disposition } : {}) };
    if (method === "HEAD") return { status: 200, headers: { ...h, "content-length": String(o.data.length) } };
    const range = /^bytes=(\d+)-(\d*)$/.exec(headers.get("range") ?? "");
    if (!range) return { status: 200, headers: { ...h, "content-length": String(o.data.length) }, body: o.data };
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : o.data.length - 1, o.data.length - 1);
    if (start > end) return error(416, "InvalidRange");
    return { status: 206, headers: { ...h, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${o.data.length}` }, body: o.data.subarray(start, end + 1) };
  }

  /** As a fetch for r2Client. */
  fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const body = init.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0);
    const r = await this.handle(init.method ?? "GET", String(url), new Headers(init.headers), body);
    const empty = init.method === "HEAD" || r.status === 204;
    return new Response(empty ? null : typeof r.body === "string" ? r.body : r.body ? new Uint8Array(r.body) : null, { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;

  /** The one file whose path ends with this, for looking at what was stored. */
  find(ending: string): (FakeObject & { path: string }) | undefined {
    for (const [path, o] of this.objects) if (path.endsWith(ending)) return { ...o, path };
  }
}
