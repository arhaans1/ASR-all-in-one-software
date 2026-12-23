import "server-only";
import { ACCESS_TOKEN_TTL_S, OAUTH_SCOPE, OAuthError } from "@asr/core";
import { isDatabaseBusy } from "@asr/db";

/** The app's public origin for this request (behind Vercel's proxy). */
export function originOf(request: Request) {
  const url = new URL(request.url);
  return `${request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")}://${request.headers.get("x-forwarded-host") ?? url.host}`;
}

/** AI apps call the OAuth endpoints from their own servers or browsers. */
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
export const preflight = () => new Response(null, { status: 204, headers: CORS });
export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...extra } });

export function oauthErrorResponse(error: unknown) {
  if (error instanceof OAuthError) return json(error.toJSON(), error.status, error.status === 401 ? { "WWW-Authenticate": 'Basic realm="asr"' } : {});
  if (isDatabaseBusy(error)) return json({ error: "temporarily_unavailable", error_description: "The service is busy. Please try again in a few seconds." }, 503, { "Retry-After": "5" });
  console.error("oauth error", error);
  return json({ error: "server_error", error_description: "Something went wrong" }, 500);
}

/** application/x-www-form-urlencoded (standard) or JSON bodies. */
export async function readParams(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  return Object.fromEntries(new URLSearchParams(await request.text()));
}

/** client_secret_basic (Authorization: Basic base64(id:secret)). */
export function basicAuth(request: Request): { clientId: string; secret: string } | null {
  const m = request.headers.get("authorization")?.match(/^Basic\s+(.+)$/i);
  if (!m) return null;
  const [id, secret] = Buffer.from(m[1]!, "base64").toString("utf8").split(":");
  return id && secret ? { clientId: decodeURIComponent(id), secret: decodeURIComponent(secret) } : null;
}

/** RFC 8414 authorization server metadata. */
export function authServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [OAUTH_SCOPE],
    service_documentation: `${origin}/`,
    access_token_lifetime: ACCESS_TOKEN_TTL_S,
  };
}

/** RFC 9728 protected resource metadata for the MCP endpoint. */
export function resourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "ASR All-in-One",
  };
}
