/**
 * A stand-in for Supabase Auth (GoTrue) for the end-to-end tests: sign-up, password sign-in, refresh,
 * the current user and sign-out, with HS256 tokens (supabase-js then checks them with GET /auth/v1/user).
 * Users are written to the test database's auth.users (the stub from packages/db/test/supabase-stub.sql),
 * so the app's triggers create their profiles exactly as in production. It also stands in for Storage
 * (/storage/v1: upload, list, public and signed reads, signed uploads, remove), keeping files in memory with no
 * access rules: storage RLS is tested in packages/db, not here. Never used outside tests.
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, scryptSync, sign as signWith, timingSafeEqual, verify as verifyWith } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import postgres from "postgres";

const SECRET = "e2e-fake-auth-secret";
const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");
// Like Supabase's asymmetric signing keys (prod): people whose email starts with "jwks-" get ES256 tokens, which the
// app checks locally with the public key from /.well-known/jwks.json (getClaims never asks the server). Everyone else
// keeps HS256 tokens, which getClaims checks by asking the server (GET /user).
const EC = generateKeyPairSync("ec", { namedCurve: "P-256" });
const EC_KID = "e2e-es256";
const EC_JWK = { ...(EC.publicKey.export({ format: "jwk" }) as Record<string, string>), kid: EC_KID, alg: "ES256", use: "sig", key_ops: ["verify"] };
const usesJwks = (email: string) => email.toLowerCase().startsWith("jwks-");

type Aal = "aal1" | "aal2";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const base32 = (buf: Buffer) => {
  let bits = "";
  for (const byte of buf) bits += byte.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((c) => B32[parseInt(c.padEnd(5, "0"), 2)]).join("");
};
const unbase32 = (s: string) => {
  const bits = [...s.replace(/=+$/, "").toUpperCase()].map((c) => B32.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
};
/** The RFC 6238 code (SHA-1, 6 digits, 30 s) for a base32 secret at a time step. */
export function totpCode(secret: string, step = Math.floor(Date.now() / 30_000)) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", unbase32(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const totpMatches = (secret: string, code: string) => {
  const now = Math.floor(Date.now() / 30_000);
  return [now - 1, now, now + 1].some((step) => totpCode(secret, step) === code);
};

type User = { id: string; email: string; meta: Record<string, unknown>; created: string };

export function startFakeAuth(port: number, databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  const passwords = new Map<string, string>(); // email → salt:hash
  const refresh = new Map<string, { id: string; aal: Aal; sid: string }>(); // refresh token → user id, session level and session
  // Sessions, as in Supabase: signing out ends them (scope local, others or global), and a token of an ended session
  // still verifies locally (getClaims) but Supabase Auth refuses it with 403 session_not_found.
  const sessionUser = new Map<string, string>(); // session id → user id
  const endedSessions = new Set<string>();
  // Two-step sign-in: authenticator apps live in auth.mfa_factors (app.mfa_required() reads it); their
  // secrets and names here. Codes are real TOTP codes (RFC 6238), so tests compute them from the secret.
  const factorInfo = new Map<string, { secret: string; name: string; created: string }>();
  const challenges = new Map<string, string>(); // challenge id → factor id
  // "Forgot password?": PKCE recovery links (the app's server client uses the PKCE flow). The email isn't
  // sent; tests read the link with GET /__last_link?email=.
  const recoveries = new Map<string, { userId: string; challenge: string }>(); // auth code → recovery
  const lastLink = new Map<string, string>(); // email → link
  // Changing the sign-in email: the new address waits for its confirmation link (token_hash, type email_change).
  const emailChanges = new Map<string, { userId: string; email: string }>(); // token hash → change
  // The pending address is kept on auth.users (email_change), as in Supabase, so cancelling (app.cancel_email_change) shows.
  const pendingEmail = async (userId: string) => {
    const [r] = await sql<{ email_change: string | null }[]>`select email_change from auth.users where id = ${userId}`;
    return r?.email_change || undefined;
  };
  const emailChangeLink = async (userId: string, email: string, to: string) => {
    for (const [k, c] of emailChanges) if (c.userId === userId) emailChanges.delete(k);
    const tokenHash = randomBytes(20).toString("hex");
    emailChanges.set(tokenHash, { userId, email });
    await sql`update auth.users set email_change = ${email}, email_change_sent_at = now() where id = ${userId}`;
    lastLink.set(email, `${to}${to.includes("?") ? "&" : "?"}token_hash=${tokenHash}&type=email_change`);
  };
  // Sign-in codes (the app's own, docs/ARCHITECTURE.md "Sign-in codes"): after a right code the server asks for a magic
  // link token with the server key (admin generate_link, nothing sent) and verifies it (verifyOtp type magiclink).
  const magicLinks = new Map<string, string>(); // token hash → user id
  const files = new Map<string, { type: string; body: Buffer }>(); // "bucket/path" → file
  const tokens = new Map<string, string>(); // signed read / upload token → "bucket/path"

  const sign = (u: User, aal: Aal, sid: string) => {
    const now = Math.floor(Date.now() / 1000);
    const es = usesJwks(u.email);
    const head = b64(JSON.stringify(es ? { alg: "ES256", typ: "JWT", kid: EC_KID } : { alg: "HS256", typ: "JWT" }));
    const amr = aal === "aal2" ? [{ method: "totp", timestamp: now }, { method: "password", timestamp: now }] : [{ method: "password", timestamp: now }];
    const body = b64(
      JSON.stringify({ sub: u.id, email: u.email, role: "authenticated", aud: "authenticated", aal, amr, iat: now, exp: now + 3600, user_metadata: u.meta, app_metadata: { provider: "email" }, session_id: sid }),
    );
    const sig = b64(es ? signWith("sha256", Buffer.from(`${head}.${body}`), { key: EC.privateKey, dsaEncoding: "ieee-p1363" }) : createHmac("sha256", SECRET).update(`${head}.${body}`).digest());
    return `${head}.${body}.${sig}`;
  };
  const verifyClaims = (token: string): { sub: string; aal: Aal; sid: string } | null => {
    const [h, b, s] = token.split(".");
    if (!h || !b || !s) return null;
    const alg = (JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: string }).alg;
    if (alg === "ES256") {
      if (!verifyWith("sha256", Buffer.from(`${h}.${b}`), { key: EC.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))) return null;
    } else {
      const want = b64(createHmac("sha256", SECRET).update(`${h}.${b}`).digest());
      if (want.length !== s.length || !timingSafeEqual(Buffer.from(want), Buffer.from(s))) return null;
    }
    const claims = JSON.parse(Buffer.from(b, "base64url").toString()) as { sub: string; exp: number; aal: Aal; session_id: string };
    return claims.exp > Date.now() / 1000 ? { sub: claims.sub, aal: claims.aal, sid: claims.session_id } : null;
  };
  const verify = (token: string) => verifyClaims(token)?.sub ?? null;
  const factorsOf = async (userId: string) => {
    const rows = await sql<{ id: string; status: string }[]>`select id, status from auth.mfa_factors where user_id = ${userId} order by id`;
    return rows.map((r) => {
      const info = factorInfo.get(r.id);
      return { id: r.id, friendly_name: info?.name ?? "", factor_type: "totp", status: r.status, created_at: info?.created ?? new Date().toISOString(), updated_at: info?.created ?? new Date().toISOString() };
    });
  };
  const userJson = async (u: User) => {
    const newEmail = await pendingEmail(u.id);
    return {
    id: u.id,
    aud: "authenticated",
    role: "authenticated",
    email: u.email,
    email_confirmed_at: u.created,
    confirmed_at: u.created,
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: u.meta,
    ...(newEmail ? { new_email: newEmail } : {}),
    identities: [],
    factors: await factorsOf(u.id),
    created_at: u.created,
    updated_at: u.created,
  };
  };
  const session = async (u: User, aal: Aal = "aal1", sid: string = randomUUID()) => {
    const rt = randomBytes(24).toString("hex");
    refresh.set(rt, { id: u.id, aal, sid });
    sessionUser.set(sid, u.id);
    await sql`update auth.users set last_sign_in_at = now() where id = ${u.id}`;
    return { access_token: sign(u, aal, sid), token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: rt, user: await userJson(u) };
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
    // Reads with the person's session (private buckets: storage.download).
    if (req.method === "GET" && (key = m(/^\/object\/(?:authenticated\/)?(.+)$/))) return serve(decodeURIComponent(key));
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
    if (req.method === "POST" && (key = m(/^\/object\/list\/([^/]+)$/))) {
      // One folder level, like Storage: files directly in it (with an id), sub-folders (id null).
      const { prefix = "", limit = 100 } = (await readBody(req)) as { prefix?: string; limit?: number };
      const base = `${key}/${prefix.replace(/\/$/, "")}/`.replace(/\/+/g, "/");
      // Files carry Storage's metadata (size, mimetype), which the app checks before recording an upload.
      const names = new Map<string, { type: string; body: Buffer } | null>();
      for (const [k, f] of files) if (k.startsWith(base)) names.set(k.slice(base.length).split("/")[0]!, k.slice(base.length).includes("/") ? null : f);
      return send(
        res,
        200,
        [...names].slice(0, limit).map(([name, f]) => (f ? { name, id: randomUUID(), metadata: { size: f.body.length, mimetype: f.type } } : { name, id: null })),
      );
    }
    if ((req.method === "POST" || req.method === "PUT") && (key = m(/^\/object\/(.+)$/))) {
      key = decodeURIComponent(key);
      if (req.method === "POST" && files.has(key) && req.headers["x-upsert"] !== "true") return fail(res, 409, "Duplicate", "The resource already exists");
      files.set(key, fileFrom(req, await readRaw(req)));
      return send(res, 200, { Key: key, Id: randomUUID() });
    }
    return fail(res, 404, "not_found", `fake storage: ${req.method} ${path} isn't implemented`);
  }

  /** PostgREST's rpc, only for what the chats call straight from the browser: as the signed-in person (RLS role and claims). */
  async function rpc(req: IncomingMessage, res: ServerResponse, name: string) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "apikey,authorization,content-type" });
      return res.end();
    }
    const who = verifyClaims((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!who) return fail(res, 401, "PGRST301", "JWT invalid");
    const b = await readBody(req);
    const arg = (k: string) => (b[k] ?? null) as string | null;
    const claims = JSON.stringify({ sub: who.sub, role: "authenticated", aal: who.aal, session_id: who.sid });
    const known = await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx`set local role authenticated`;
      if (name === "comm_seen") return [...(await tx<{ v: unknown }[]>`select public.comm_seen(${arg("p_me")}, ${arg("p_agency")}, ${arg("p_topic")}) as v`)];
      if (name === "comm_read") await tx`select public.comm_read(${arg("p_me")}, ${arg("p_topic")})`;
      else if (name === "comm_delivered") await tx`select public.comm_delivered(${arg("p_me")}, ${arg("p_conversation")})`;
      else return null;
      return [] as { v: unknown }[];
    });
    if (!known) return fail(res, 404, "PGRST202", `fake rpc: ${name} isn't implemented`);
    if (known.length) return send(res, 200, known[0]!.v);
    res.writeHead(204, { "access-control-allow-origin": "*" });
    res.end();
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      if (url.pathname.startsWith("/rest/v1/rpc/")) return await rpc(req, res, url.pathname.slice("/rest/v1/rpc/".length));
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
      if (path === "/.well-known/jwks.json") return send(res, 200, { keys: [EC_JWK] });
      if (req.method === "POST" && path === "/signup") {
        const b = await readBody(req);
        const email = String(b.email ?? "").toLowerCase();
        if (await byEmail(email)) return fail(res, 422, "user_already_exists", "User already registered");
        const meta = (b.data as Record<string, unknown>) ?? {};
        const [r] = await sql<{ id: string }[]>`insert into auth.users (email, raw_user_meta_data) values (${email}, ${sql.json(meta as never)}) returning id`;
        passwords.set(email, hash(String(b.password ?? "")));
        return send(res, 200, await session((await byId(r!.id))!));
      }
      if (req.method === "POST" && path === "/token") {
        const b = await readBody(req);
        const grant = url.searchParams.get("grant_type");
        if (grant === "password") {
          const u = await byEmail(String(b.email ?? ""));
          if (!u || !check(String(b.password ?? ""), passwords.get(u.email.toLowerCase()))) return fail(res, 400, "invalid_credentials", "Invalid login credentials");
          return send(res, 200, await session(u));
        }
        if (grant === "pkce") {
          const code = String(b.auth_code ?? "");
          const r = recoveries.get(code);
          recoveries.delete(code);
          const verifier = String(b.code_verifier ?? "");
          if (!r || b64(createHash("sha256").update(verifier).digest()) !== r.challenge) return fail(res, 404, "flow_state_not_found", "invalid flow state, no valid flow state found");
          return send(res, 200, await session((await byId(r.userId))!));
        }
        if (grant === "refresh_token") {
          const r = refresh.get(String(b.refresh_token ?? ""));
          const u = r && !endedSessions.has(r.sid) ? await byId(r.id) : null;
          if (!u) return fail(res, 400, "refresh_token_not_found", "Invalid Refresh Token");
          return send(res, 200, await session(u, r!.aal, r!.sid));
        }
        return fail(res, 400, "unsupported_grant_type", "Unsupported grant type");
      }
      const auth = (req.headers.authorization ?? "").replace(/^Bearer /i, "");
      const sid = verifyClaims(auth)?.sid;
      if (sid && endedSessions.has(sid)) return fail(res, 403, "session_not_found", "Session not found");
      if (path === "/user") {
        const id = verify(auth);
        const u = id ? await byId(id) : null;
        if (!u) return fail(res, 403, "bad_jwt", "invalid JWT");
        if (req.method === "PUT") {
          const b = await readBody(req);
          if (typeof b.password === "string") {
            // As Supabase: with an authenticator added, changing the password needs an aal2 session.
            if ((await factorsOf(u.id)).some((f) => f.status === "verified") && verifyClaims(auth)?.aal !== "aal2") return fail(res, 403, "insufficient_aal", "AAL2 session is required to update email or password when MFA is enabled.");
            if (check(b.password, passwords.get(u.email.toLowerCase()))) return fail(res, 422, "same_password", "New password should be different from the old password.");
            passwords.set(u.email.toLowerCase(), hash(b.password));
          }
          if (typeof b.email === "string" && b.email.toLowerCase() !== u.email.toLowerCase()) {
            if ((await factorsOf(u.id)).some((f) => f.status === "verified") && verifyClaims(auth)?.aal !== "aal2") return fail(res, 403, "insufficient_aal", "AAL2 session is required to update email or password when MFA is enabled.");
            if (await byEmail(b.email)) return fail(res, 422, "email_exists", "A user with this email address has already been registered");
            // As Supabase: one email change email a minute per person, cancelled or not (email_change_sent_at stays).
            const [last] = await sql<{ left: number | null }[]>`select ceil(60 - extract(epoch from now() - email_change_sent_at))::int as left from auth.users where id = ${u.id}`;
            if (last?.left && last.left > 0) return fail(res, 429, "over_email_send_rate_limit", `For security purposes, you can only request this after ${last.left} seconds.`);
            await emailChangeLink(u.id, b.email.toLowerCase(), url.searchParams.get("redirect_to") ?? "");
          }
        }
        return send(res, 200, await userJson(u));
      }
      if (req.method === "POST" && path === "/admin/generate_link") {
        // The server key (E2E_FORM_FILES_KEY in the e2e run, servers/env.ts), as Supabase checks its secret key.
        if (req.headers.apikey !== "e2e-form-files") return fail(res, 401, "no_authorization", "This endpoint requires a valid service key");
        const b = await readBody(req);
        if (b.type !== "magiclink") return fail(res, 400, "validation_failed", `fake auth: generate_link ${String(b.type)} isn't implemented`);
        const u = await byEmail(String(b.email ?? ""));
        if (!u) return fail(res, 404, "user_not_found", "User not found");
        const tokenHash = randomBytes(20).toString("hex");
        magicLinks.set(tokenHash, u.id);
        return send(res, 200, { id: u.id, email: u.email, properties: { hashed_token: tokenHash, verification_type: "magiclink" } });
      }
      // An invited person's first sign-in with a code (login-otp.ts ensureInvitedAccount): the account, already confirmed.
      if (req.method === "POST" && path === "/admin/users") {
        if (req.headers.apikey !== "e2e-form-files") return fail(res, 401, "no_authorization", "This endpoint requires a valid service key");
        const b = await readBody(req);
        const email = String(b.email ?? "").toLowerCase();
        if (!email.includes("@")) return fail(res, 400, "validation_failed", "Unable to validate email address: invalid format");
        if (b.email_confirm !== true) return fail(res, 400, "validation_failed", "fake auth: admin users without email_confirm isn't implemented");
        if (await byEmail(email)) return fail(res, 422, "email_exists", "A user with this email address has already been registered");
        const [r] = await sql<{ id: string }[]>`insert into auth.users (email, raw_user_meta_data) values (${email}, ${sql.json((b.user_metadata ?? {}) as never)}) returning id`;
        return send(res, 200, await userJson((await byId(r!.id))!));
      }
      // Confirming an email change (verifyOtp with the link's token_hash): the address changes, and a session comes back.
      if (req.method === "POST" && path === "/verify") {
        const b = await readBody(req);
        if (b.type === "magiclink") {
          const userId = magicLinks.get(String(b.token_hash ?? ""));
          magicLinks.delete(String(b.token_hash ?? ""));
          const u = userId ? await byId(userId) : null;
          if (!u) return fail(res, 403, "otp_expired", "Email link is invalid or has expired");
          return send(res, 200, await session(u));
        }
        const found = b.type === "email_change" ? emailChanges.get(String(b.token_hash ?? "")) : undefined;
        const change = found && (await pendingEmail(found.userId)) === found.email ? found : undefined;
        if (!change) return fail(res, 403, "otp_expired", "Email link is invalid or has expired");
        emailChanges.delete(String(b.token_hash));
        const before = await byId(change.userId);
        await sql`update auth.users set email = ${change.email}, email_change = '', email_change_sent_at = null where id = ${change.userId}`;
        const pw = before ? passwords.get(before.email.toLowerCase()) : undefined;
        if (pw) passwords.set(change.email, pw);
        const u = await byId(change.userId);
        return send(res, 200, await session(u!));
      }
      // Sending the email change link again (auth.resend type email_change): a new link for the pending address.
      if (req.method === "POST" && path === "/resend") {
        const b = await readBody(req);
        const email = String(b.email ?? "").toLowerCase();
        const [row] = b.type === "email_change" && email ? await sql<{ id: string }[]>`select id from auth.users where email_change = ${email}` : [];
        if (row) await emailChangeLink(row.id, email, url.searchParams.get("redirect_to") ?? "");
        return send(res, 200, {});
      }
      if (req.method === "POST" && path === "/logout") {
        const who = verifyClaims(auth);
        if (who) {
          const scope = url.searchParams.get("scope") ?? "global";
          for (const [s, user] of sessionUser) {
            if (user !== who.sub) continue;
            if (scope === "local" ? s === who.sid : scope === "others" ? s !== who.sid : true) endedSessions.add(s);
          }
        }
        return send(res, 204, {});
      }
      // Sign-in links for existing accounts only (create_user false, all the app asks for); the email itself isn't made.
      if (req.method === "POST" && path === "/otp") {
        const b = await readBody(req);
        if (!(await byEmail(String(b.email ?? "")))) return fail(res, 422, "otp_disabled", "Signups not allowed for otp");
        return send(res, 200, {});
      }
      if (req.method === "POST" && path === "/recover") {
        const b = await readBody(req);
        const u = await byEmail(String(b.email ?? ""));
        if (u && b.code_challenge) {
          const code = randomUUID();
          recoveries.set(code, { userId: u.id, challenge: String(b.code_challenge) });
          const to = url.searchParams.get("redirect_to") ?? "";
          lastLink.set(u.email.toLowerCase(), `${to}${to.includes("?") ? "&" : "?"}code=${code}`);
        }
        return send(res, 200, {});
      }
      if (req.method === "GET" && path === "/__last_link") return send(res, 200, { link: lastLink.get(String(url.searchParams.get("email")).toLowerCase()) ?? null });
      if (path === "/factors" || path.startsWith("/factors/")) {
        const who = verifyClaims(auth);
        const u = who ? await byId(who.sub) : null;
        if (!u) return fail(res, 403, "bad_jwt", "invalid JWT");
        const mine = await factorsOf(u.id);
        if (req.method === "POST" && path === "/factors") {
          const b = await readBody(req);
          const name = String(b.friendly_name ?? "");
          if (mine.some((f) => f.friendly_name === name)) return fail(res, 422, "mfa_factor_name_conflict", `A factor with the friendly name "${name}" for this user already exists`);
          if (mine.some((f) => f.status === "verified") && who!.aal !== "aal2") return fail(res, 422, "insufficient_aal", "AAL2 required to enroll a new factor");
          const [r] = await sql<{ id: string }[]>`insert into auth.mfa_factors (user_id, factor_type, status) values (${u.id}, 'totp', 'unverified') returning id`;
          const secret = base32(randomBytes(20));
          factorInfo.set(r!.id, { secret, name, created: new Date().toISOString() });
          const uri = `otpauth://totp/${encodeURIComponent(String(b.issuer ?? ""))}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(String(b.issuer ?? ""))}`;
          return send(res, 200, { id: r!.id, type: "totp", friendly_name: name, totp: { qr_code: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`, secret, uri } });
        }
        const m = /^\/factors\/([0-9a-f-]{36})(\/challenge|\/verify)?$/.exec(path);
        const factor = m ? mine.find((f) => f.id === m[1]) : undefined;
        if (!m || !factor) return fail(res, 404, "mfa_factor_not_found", "Factor not found");
        if (req.method === "POST" && m[2] === "/challenge") {
          const id = randomUUID();
          challenges.set(id, factor.id);
          return send(res, 200, { id, type: "totp", expires_at: Math.floor(Date.now() / 1000) + 300 });
        }
        if (req.method === "POST" && m[2] === "/verify") {
          const b = await readBody(req);
          if (challenges.get(String(b.challenge_id ?? "")) !== factor.id) return fail(res, 422, "mfa_challenge_expired", "Challenge not found");
          challenges.delete(String(b.challenge_id));
          if (!totpMatches(factorInfo.get(factor.id)!.secret, String(b.code ?? ""))) return fail(res, 422, "mfa_verification_failed", "Invalid TOTP code entered");
          await sql`update auth.mfa_factors set status = 'verified' where id = ${factor.id}`;
          return send(res, 200, await session(u, "aal2"));
        }
        if (req.method === "DELETE" && !m[2]) {
          if (factor.status === "verified" && who!.aal !== "aal2") return fail(res, 422, "insufficient_aal", "AAL2 required to unenroll verified factor");
          await sql`delete from auth.mfa_factors where id = ${factor.id}`;
          factorInfo.delete(factor.id);
          return send(res, 200, { id: factor.id });
        }
        return fail(res, 404, "not_found", `fake auth: ${req.method} ${path} isn't implemented`);
      }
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
