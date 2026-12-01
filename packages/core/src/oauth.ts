/**
 * OAuth 2.1 authorization server for the MCP connector (Claude, ChatGPT, Grok custom connectors).
 * Dynamic client registration (RFC 7591), authorization code with PKCE S256 (required), rotating
 * refresh tokens, revocation (RFC 7009). Tokens act as the person who approved, so row-level
 * security decides what an app can reach: a client user's own account; an agency's features and
 * all its client accounts; everything for a super admin.
 *
 * Steps with secrets run with withService; approving runs as the signed-in person.
 */
import { oauthTokens, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { UserFacingError } from "./errors";

export const OAUTH_SCOPE = "mcp";
export const ACCESS_TOKEN_TTL_S = 3600;
const REFRESH_TOKEN_TTL_MS = 30 * 86_400_000;
const ACCESS_PREFIX = "asr_at_";
const REFRESH_PREFIX = "asr_rt_";

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const random = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** An OAuth protocol error (RFC 6749 §5.2 / RFC 7591 §3.2.2). */
export class OAuthError extends Error {
  constructor(
    public code: "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "invalid_redirect_uri" | "invalid_client_metadata" | "access_denied",
    message: string,
    public status = 400,
  ) {
    super(message);
  }
  toJSON() {
    return { error: this.code, error_description: this.message };
  }
}

// ── Registration ──────────────────────────────────────────────────────────────────────

/** https anywhere; plain http only for the person's own computer (native apps). */
export function allowedRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export const clientRegistrationInput = z.object({
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).default("none"),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  scope: z.string().optional(),
});

/** RFC 7591: an app registers itself; returns its client id (and a secret for confidential clients). */
export async function registerClient(tx: UserTx, raw: unknown) {
  const parsed = clientRegistrationInput.safeParse(raw);
  if (!parsed.success) throw new OAuthError("invalid_client_metadata", parsed.error.issues[0]?.message ?? "Invalid registration");
  const d = parsed.data;
  if (!d.redirect_uris.every(allowedRedirect)) throw new OAuthError("invalid_redirect_uri", "Redirect URIs must use https (or http on localhost)");
  if (d.grant_types && d.grant_types.some((g) => g !== "authorization_code" && g !== "refresh_token")) throw new OAuthError("invalid_client_metadata", "Only authorization_code and refresh_token are supported");
  const clientId = `mcp_${randomBytes(16).toString("hex")}`;
  const secret = d.token_endpoint_auth_method === "none" ? null : random("asr_cs_");
  const name = d.client_name || "AI app";
  await tx.execute(sql`select app.oauth_register_client(${clientId}, ${secret ? sha256(secret) : null}, ${name}, ${sql`array[${sql.join(d.redirect_uris.map((u) => sql`${u}`), sql`, `)}]::text[]`})`);
  return {
    client_id: clientId,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: d.redirect_uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: d.token_endpoint_auth_method,
    scope: OAUTH_SCOPE,
  };
}

// ── Authorize (consent) ──────────────────────────────────────────────────────────────

export const authorizeInput = z.object({
  response_type: z.literal("code", { message: "response_type must be code" }),
  client_id: z.string().min(1).max(100),
  redirect_uri: z.string().min(1).max(2000),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "A PKCE code_challenge is required"),
  code_challenge_method: z.literal("S256", { message: "code_challenge_method must be S256" }),
  state: z.string().max(2000).optional(),
  scope: z.string().max(200).optional(),
  resource: z.string().max(500).optional(),
});
export type AuthorizeRequest = z.infer<typeof authorizeInput>;

/** The app asking for access, if the request is valid (shown on the consent page). */
export async function clientForAuthorize(tx: UserTx, req: AuthorizeRequest): Promise<{ name: string } | null> {
  const [c] = await tx.execute<{ name: string; redirect_uris: string[] }>(sql`select * from app.oauth_client_info(${req.client_id})`);
  if (!c || !c.redirect_uris.includes(req.redirect_uri)) return null;
  return { name: c.name };
}

/** The person approved: a one-time code for the app (run as the signed-in person). */
export async function createAuthorizationCode(tx: UserTx, req: AuthorizeRequest): Promise<string> {
  const code = random("asr_code_");
  await tx.execute(sql`select app.oauth_create_code(${sha256(code)}, ${req.client_id}, ${req.redirect_uri}, ${req.code_challenge}, ${OAUTH_SCOPE}, ${req.resource ?? null})`);
  return code;
}

export function redirectWith(uri: string, params: Record<string, string | undefined>) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

// ── Token endpoint (run withService) ───────────────────────────────────────────────────

async function checkClient(tx: UserTx, clientId: string, secret: string | null) {
  const [c] = await tx.execute<{ secret_hash: string | null; found: boolean }>(sql`select * from app.oauth_client_secret(${clientId})`);
  if (!c?.found) throw new OAuthError("invalid_client", "Unknown client", 401);
  if (c.secret_hash) {
    const got = Buffer.from(sha256(secret ?? ""));
    const want = Buffer.from(c.secret_hash);
    if (!secret || got.length !== want.length || !timingSafeEqual(got, want)) throw new OAuthError("invalid_client", "Client authentication failed", 401);
  }
}

async function issue(tx: UserTx, clientId: string, userId: string, scope: string) {
  const access = random(ACCESS_PREFIX);
  const refresh = random(REFRESH_PREFIX);
  const now = Date.now();
  await tx.execute(
    sql`select app.oauth_issue_tokens(${clientId}, ${userId}::uuid, ${sha256(access)}, ${sha256(refresh)}, ${new Date(now + ACCESS_TOKEN_TTL_S * 1000).toISOString()}::timestamptz, ${new Date(now + REFRESH_TOKEN_TTL_MS).toISOString()}::timestamptz, ${scope})`,
  );
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope };
}

export type TokenRequest = Record<string, string | undefined>;

/** RFC 6749 token endpoint: authorization_code (with PKCE) or refresh_token. */
export async function tokenGrant(tx: UserTx, p: TokenRequest, basicAuth: { clientId: string; secret: string } | null) {
  const clientId = basicAuth?.clientId ?? p.client_id;
  if (!clientId) throw new OAuthError("invalid_request", "client_id is required");
  await checkClient(tx, clientId, basicAuth?.secret ?? p.client_secret ?? null);
  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.redirect_uri || !p.code_verifier) throw new OAuthError("invalid_request", "code, redirect_uri and code_verifier are required");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)) throw new OAuthError("invalid_grant", "Invalid code_verifier");
    const [c] = await tx.execute<{ user_id: string; code_challenge: string; scope: string }>(sql`select * from app.oauth_take_code(${sha256(p.code)}, ${clientId}, ${p.redirect_uri})`);
    if (!c) throw new OAuthError("invalid_grant", "The code is invalid, expired or already used");
    const got = Buffer.from(s256(p.code_verifier));
    const want = Buffer.from(c.code_challenge);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new OAuthError("invalid_grant", "PKCE verification failed");
    return issue(tx, clientId, c.user_id, c.scope);
  }
  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token?.startsWith(REFRESH_PREFIX)) throw new OAuthError("invalid_grant", "Invalid refresh token");
    const access = random(ACCESS_PREFIX);
    const refresh = random(REFRESH_PREFIX);
    const now = Date.now();
    const [r] = await tx.execute<{ user_id: string; scope: string }>(
      sql`select * from app.oauth_refresh(${sha256(p.refresh_token)}, ${clientId}, ${sha256(access)}, ${sha256(refresh)}, ${new Date(now + ACCESS_TOKEN_TTL_S * 1000).toISOString()}::timestamptz, ${new Date(now + REFRESH_TOKEN_TTL_MS).toISOString()}::timestamptz)`,
    );
    if (!r) throw new OAuthError("invalid_grant", "The refresh token is invalid, expired or revoked");
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope: r.scope };
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

/** RFC 7009: revoke by either token. Always succeeds (no hint whether the token existed). */
export async function revokeOAuthToken(tx: UserTx, token: string, clientId: string, secret: string | null) {
  await checkClient(tx, clientId, secret);
  await tx.execute(sql`select app.oauth_revoke(${sha256(token)}, ${clientId})`);
}

export type OAuthIdentity = { tokenId: string; userId: string; clientId: string };

/** The MCP endpoint: who an access token acts as (run withService). */
export async function resolveOAuthToken(tx: UserTx, token: string): Promise<OAuthIdentity | null> {
  if (!token.startsWith(ACCESS_PREFIX) || token.length > 120) return null;
  const [r] = await tx.execute<{ token_id: string; user_id: string; client_id: string }>(sql`select * from app.oauth_resolve_token(${sha256(token)})`);
  return r ? { tokenId: r.token_id, userId: r.user_id, clientId: r.client_id } : null;
}

export const isOAuthAccessToken = (t: string) => t.startsWith(ACCESS_PREFIX);

// ── The person's approved apps (RLS) ──────────────────────────────────────────────────

export async function listMyOAuthApps(tx: UserTx) {
  return tx.execute<{ id: string; client_name: string; created_at: Date; last_used_at: Date | null }>(sql`select * from app.my_oauth_apps()`);
}

export async function revokeMyOAuthApp(tx: UserTx, userId: string, id: string) {
  const rows = await tx
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.id, id), eq(oauthTokens.userId, userId), isNull(oauthTokens.revokedAt)))
    .returning({ id: oauthTokens.id });
  if (!rows.length) throw new UserFacingError("That app isn't connected.");
}
