/**
 * A stand-in for Supabase Auth (GoTrue) for the end-to-end tests: sign-up, password sign-in, refresh,
 * the current user and sign-out, with HS256 tokens (supabase-js then checks them with GET /auth/v1/user).
 * Users are written to the test database's auth.users (the stub from packages/db/test/supabase-stub.sql),
 * so the app's triggers create their profiles exactly as in production. It also stands in for Storage
 * (/storage/v1: upload, public and signed reads, signed uploads, remove), keeping files in memory with no
 * access rules: storage RLS is tested in packages/db, not here. Never used outside tests.
 */
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import postgres from "postgres";

const SECRET = "e2e-fake-auth-secret";
const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");

type User = { id: string; email: string; meta: Record<string, unknown>; created: string };

export function startFakeAuth(port: number, databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  const passwords = new Map<string, string>(); // email → salt:hash
  const refresh = new Map<string, string>(); // refresh token → user id
  const files = new Map<string, { type: string; body: Buffer }>(); // "bucket/path" → file
  const tokens = new Map<string, string>(); // signed read / upload token → "bucket/path"

  const sign = (u: User) => {
    const now = Math.floor(Date.now() / 1000);
    const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = b64(
      JSON.stringify({ sub: u.id, email: u.email, role: "authenticated", aud: "authenticated", aal: "aal1", iat: now, exp: now + 3600, user_metadata: u.meta, app_metadata: { provider: "email" }, session_id: randomUUID() }),
    );
    const sig = b64(createHmac("sha256", SECRET).update(`${head}.${body}`).digest());
    return `${head}.${body}.${sig}`;
  };
  const verify = (token: string): string | null => {
    const [h, b, s] = token.split(".");
    if (!h || !b || !s) return null;
    const want = b64(createHmac("sha256", SECRET).update(`${h}.${b}`).digest());
    if (want.length !== s.length || !timingSafeEqual(Buffer.from(want), Buffer.from(s))) return null;
    const claims = JSON.parse(Buffer.from(b, "base64url").toString()) as { sub: string; exp: number };
    return claims.exp > Date.now() / 1000 ? claims.sub : null;
  };
  const userJson = (u: User) => ({
    id: u.id,
    aud: "authenticated",
    role: "authenticated",
    email: u.email,
    email_confirmed_at: u.created,
    confirmed_at: u.created,
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: u.meta,
    identities: [],
    factors: [],
    created_at: u.created,
    updated_at: u.created,
  });
  const session = (u: User) => {
    const rt = randomBytes(24).toString("hex");
    refresh.set(rt, u.id);
    return { access_token: sign(u), token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: rt, user: userJson(u) };
  };
  const byId = async (id: string) => {
    const [r] = await sql<{ id: string; email: string; meta: Record<string, unknown> }[]>`select id, email, raw_user_meta_data as meta from auth.users where id = ${id}`;
    return r ? ({ ...r, created: new Date().toISOString() } as User) : null;
  };
  const byEmail = async (email: string) => {
    const [r] = await sql<{ id: string }[]>`select id from auth.users where lower(email) = lower(${email})`;
    return r ? byId(r.id) : null;
  };
  const hash = (pw: string) => {
    const salt = randomBytes(8).toString("hex");
    return `${salt}:${scryptSync(pw, salt, 32).toString("hex")}`;
  };
  const check = (pw: string, stored: string | undefined) => {
    if (!stored) return false;
    const [salt, h] = stored.split(":");
    return scryptSync(pw, salt!, 32).toString("hex") === h;
  };

  const readBody = async (req: IncomingMessage) => {
    let raw = "";
    for await (const c of req) raw += c;
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  };
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, status: number, code: string, msg: string) => send(res, status, { code: status, error_code: code, msg, message: msg, error: code, error_description: msg });

  const readRaw = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  };
  /** A file from a multipart body (storage-js sends FormData for Blob/File uploads) or the raw body. */
  const fileFrom = (req: IncomingMessage, raw: Buffer) => {
    const type = String(req.headers["content-type"] ?? "application/octet-stream");
    const boundary = /multipart\/form-data; boundary=(.+)$/.exec(type)?.[1];
    if (!boundary) return { type, body: raw };
    const text = raw.toString("latin1");
    const part = text.split(`--${boundary}`).find((p) => /filename=|name="file"|name=""/.test(p)) ?? "";
    const head = part.slice(0, part.indexOf("\r\n\r\n"));
    const body = part.slice(part.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "");
    return { type: /content-type: (.+)/i.exec(head)?.[1]?.trim() ?? "application/octet-stream", body: Buffer.from(body, "latin1") };
  };
  async function storage(req: IncomingMessage, res: ServerResponse, path: string, url: URL) {
    const m = (re: RegExp) => re.exec(path)?.[1];
    const serve = (key: string | undefined) => {
      const f = key ? files.get(key) : undefined;
      if (!f) return fail(res, 404, "not_found", "Object not found");
      res.writeHead(200, { "content-type": f.type, "access-control-allow-origin": "*" });
      res.end(f.body);
    };
    const token = () => randomBytes(12).toString("hex");
    let key: string | undefined;
    if (req.method === "GET" && (key = m(/^\/object\/public\/(.+)$/))) return serve(decodeURIComponent(key));
    if (req.method === "GET" && m(/^\/object\/sign\/(.+)$/)) return serve(tokens.get(url.searchParams.get("token") ?? ""));
    if (req.method === "POST" && (key = m(/^\/object\/sign\/(.+)$/))) {
      const t = token();
      tokens.set(t, decodeURIComponent(key));
      return send(res, 200, { signedURL: `/object/sign/${key}?token=${t}` });
    }
    if (req.method === "POST" && (key = m(/^\/object\/upload\/sign\/(.+)$/))) {
      const t = token();
      tokens.set(t, decodeURIComponent(key));
      return send(res, 200, { url: `/object/upload/sign/${key}?token=${t}`, token: t });
    }
    if (req.method === "PUT" && (key = m(/^\/object\/upload\/sign\/(.+)$/))) {
      const target = tokens.get(url.searchParams.get("token") ?? "");
      if (!target || target !== decodeURIComponent(key)) return fail(res, 400, "invalid_token", "Invalid upload token");
      files.set(target, fileFrom(req, await readRaw(req)));
      return send(res, 200, { Key: target });
    }
    if (req.method === "DELETE" && (key = m(/^\/object\/([^/]+)$/))) {
      const { prefixes = [] } = (await readBody(req)) as { prefixes?: string[] };
      const gone = prefixes.filter((p) => files.delete(`${key}/${p}`));
      return send(res, 200, gone.map((name) => ({ name })));
    }
    if ((req.method === "POST" || req.method === "PUT") && (key = m(/^\/object\/(.+)$/))) {
      key = decodeURIComponent(key);
      if (req.method === "POST" && files.has(key) && req.headers["x-upsert"] !== "true") return fail(res, 409, "Duplicate", "The resource already exists");
      files.set(key, fileFrom(req, await readRaw(req)));
      return send(res, 200, { Key: key, Id: randomUUID() });
    }
    return fail(res, 404, "not_found", `fake storage: ${req.method} ${path} isn't implemented`);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      if (url.pathname.startsWith("/storage/v1/")) {
        if (req.method === "OPTIONS") {
          res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PUT,DELETE", "access-control-allow-headers": "*" });
          return res.end();
        }
        return await storage(req, res, url.pathname.slice("/storage/v1".length), url);
      }
      const path = url.pathname.replace(/^\/auth\/v1/, "");
      if (req.method === "OPTIONS") return send(res, 204, {});
      if (path === "/health") return send(res, 200, { ok: true });
      if (req.method === "POST" && path === "/signup") {
        const b = await readBody(req);
        const email = String(b.email ?? "").toLowerCase();
        if (await byEmail(email)) return fail(res, 422, "user_already_exists", "User already registered");
        const meta = (b.data as Record<string, unknown>) ?? {};
        const [r] = await sql<{ id: string }[]>`insert into auth.users (email, raw_user_meta_data) values (${email}, ${sql.json(meta as never)}) returning id`;
        passwords.set(email, hash(String(b.password ?? "")));
        return send(res, 200, session((await byId(r!.id))!));
      }
      if (req.method === "POST" && path === "/token") {
        const b = await readBody(req);
        const grant = url.searchParams.get("grant_type");
        if (grant === "password") {
          const u = await byEmail(String(b.email ?? ""));
          if (!u || !check(String(b.password ?? ""), passwords.get(u.email.toLowerCase()))) return fail(res, 400, "invalid_credentials", "Invalid login credentials");
          return send(res, 200, session(u));
        }
        if (grant === "refresh_token") {
          const id = refresh.get(String(b.refresh_token ?? ""));
          const u = id ? await byId(id) : null;
          if (!u) return fail(res, 400, "refresh_token_not_found", "Invalid Refresh Token");
          return send(res, 200, session(u));
        }
        return fail(res, 400, "unsupported_grant_type", "Unsupported grant type");
      }
      const auth = (req.headers.authorization ?? "").replace(/^Bearer /i, "");
      if (path === "/user") {
        const id = verify(auth);
        const u = id ? await byId(id) : null;
        if (!u) return fail(res, 403, "bad_jwt", "invalid JWT");
        if (req.method === "PUT") {
          const b = await readBody(req);
          if (typeof b.password === "string") passwords.set(u.email.toLowerCase(), hash(b.password));
        }
        return send(res, 200, userJson(u));
      }
      if (req.method === "POST" && path === "/logout") return send(res, 204, {});
      if (path === "/factors" || path.startsWith("/factors")) return send(res, 200, []);
      // Test helper: give a seeded user (inserted straight into auth.users) a password.
      if (req.method === "POST" && path === "/__set_password") {
        const b = await readBody(req);
        passwords.set(String(b.email).toLowerCase(), hash(String(b.password)));
        return send(res, 200, { ok: true });
      }
      return fail(res, 404, "not_found", `fake auth: ${req.method} ${path} isn't implemented`);
    } catch (error) {
      console.error("[fake-auth]", error);
      return fail(res, 500, "unexpected_failure", String(error));
    }
  });
  server.listen(port);
  return { close: async () => { server.close(); await sql.end(); } };
}
