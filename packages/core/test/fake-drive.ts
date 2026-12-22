import { createHash } from "node:crypto";
import type { FakeAnswer } from "./fake-r2";

/** The parts of Google Drive's v3 API and token endpoint that imports use, over a little tree of files. */
export type FakeFile = {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  data?: Buffer;
  modifiedTime?: string;
  trashed?: boolean;
  noDownload?: boolean;
  shared?: boolean;
  shortcutTo?: string;
  /** What /export gives; `tooBig` makes it answer "exportSizeLimitExceeded", so the export link is used. */
  exported?: Buffer;
  tooBig?: boolean;
};
export const FOLDER = "application/vnd.google-apps.folder";
const json = (body: unknown, status = 200): FakeAnswer => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const refuse = (status: number, reason: string) => json({ error: { code: status, errors: [{ reason }] } }, status);

export class FakeDrive {
  calls: string[] = [];
  email = "team@example.com";
  /** The refresh token still works. */
  connected = true;
  /** Return an answer to break a call. */
  intercept?: (url: URL, headers: Headers) => FakeAnswer | null | undefined;
  pageSize = 1000;
  constructor(
    public files: FakeFile[],
    public drives: { id: string; name: string }[] = [],
  ) {}

  private out(f: FakeFile) {
    const target = f.shortcutTo ? this.files.find((x) => x.id === f.shortcutTo) : undefined;
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      modifiedTime: f.modifiedTime ?? "2026-01-01T00:00:00.000Z",
      trashed: !!f.trashed,
      capabilities: { canDownload: !f.noDownload },
      ...(f.data ? { size: String(f.data.length), md5Checksum: createHash("md5").update(f.data).digest("hex") } : {}),
      ...(f.shortcutTo ? { shortcutDetails: { targetId: f.shortcutTo, targetMimeType: target?.mimeType ?? "" } } : {}),
    };
  }

  handle(href: string, headers: Headers, form = new URLSearchParams()): FakeAnswer {
    const url = new URL(href);
    this.calls.push(`${url.pathname}${url.search}${headers.get("range") ? ` ${headers.get("range")}` : ""}`);
    const broken = this.intercept?.(url, headers);
    if (broken) return broken;
    if (url.pathname === "/revoke") return json({});
    if (url.pathname === "/token") {
      if (!this.connected) return json({ error: "invalid_grant" }, 400);
      const claims = Buffer.from(JSON.stringify({ email: this.email, email_verified: true })).toString("base64url");
      return json({
        access_token: "access",
        expires_in: 3600,
        ...(form.get("grant_type") === "authorization_code" ? { refresh_token: "refresh", scope: "openid email https://www.googleapis.com/auth/drive.readonly", id_token: `h.${claims}.s` } : {}),
      });
    }
    if (headers.get("authorization") !== "Bearer access") return refuse(401, "authError");
    if (url.pathname === "/big-export") {
      const f = this.files.find((x) => x.id === url.searchParams.get("id"));
      return f?.exported ? { status: 200, headers: { "content-type": "application/octet-stream" }, body: f.exported } : { status: 200, headers: { "content-type": "text/html" }, body: "<html>Sign in" };
    }
    if (url.pathname === "/drive/v3/drives") return json({ drives: this.drives });
    if (url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const name = /name contains '([^']+)'/.exec(q)?.[1]?.toLowerCase();
      const found = this.files.filter((f) => !f.trashed && (parent ? f.parents.includes(parent) : q.includes("sharedWithMe") ? f.shared : name ? f.name.toLowerCase().includes(name) : true));
      const at = Number(url.searchParams.get("pageToken") ?? 0);
      const size = Math.min(this.pageSize, Number(url.searchParams.get("pageSize") ?? 100));
      return json({ files: found.slice(at, at + size).map((f) => this.out(f)), ...(found.length > at + size ? { nextPageToken: String(at + size) } : {}) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(url.pathname);
    const f = m && this.files.find((x) => x.id === m[1]);
    if (!f) return refuse(404, "notFound");
    if (m[2]) {
      if (f.tooBig) return refuse(403, "exportSizeLimitExceeded");
      return f.exported ? { status: 200, headers: { "content-type": "application/octet-stream" }, body: f.exported } : refuse(403, "fileNotExportable");
    }
    if (url.searchParams.get("fields") === "exportLinks") return json({ exportLinks: Object.fromEntries(["wordprocessingml.document", "spreadsheetml.sheet", "presentationml.presentation"].map((k) => [`application/vnd.openxmlformats-officedocument.${k}`, `https://docs.google.com/big-export?id=${f.id}`])) });
    if (url.searchParams.get("alt") !== "media") return json(this.out(f));
    if (f.noDownload) return refuse(403, "cannotDownloadFile");
    const data = f.data!;
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "");
    if (!range) return { status: 200, body: data };
    const part = data.subarray(Number(range[1]), Number(range[2]) + 1);
    return { status: 206, headers: { "content-length": String(part.length) }, body: part };
  }

  fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const r = this.handle(String(url), new Headers(init.headers), init.body instanceof URLSearchParams ? init.body : new URLSearchParams());
    return new Response(typeof r.body === "string" ? r.body : r.body ? new Uint8Array(r.body) : null, { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
}
