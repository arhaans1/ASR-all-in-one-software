import { isOAuthAccessToken, resolveApiToken, resolveOAuthToken } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildMcpServer, type McpIdentity } from "@/lib/mcp";
import { CORS, originOf, preflight } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/**
 * MCP endpoint (Streamable HTTP, stateless). Connect as a custom connector (Claude, Grok) or app
 * (ChatGPT): the app signs you in with OAuth (discovery at /.well-known/oauth-protected-resource)
 * and acts as you. Old access keys (one client account each) still work as "Authorization: Bearer
 * <key>" or in the URL (/api/mcp/<key>).
 */
async function handle(request: Request, { params }: { params: Promise<{ token?: string[] }> }) {
  const { token: path } = await params;
  const origin = originOf(request);
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const key = bearer ?? path?.[0];
  let identity: McpIdentity | null = null;
  if (key && isOAuthAccessToken(key)) {
    const r = await withService(getDatabase(), (tx) => resolveOAuthToken(tx, key));
    if (r) identity = { userId: r.userId };
  } else if (key) {
    const r = await withAnon(getDatabase(), (tx) => resolveApiToken(tx, key));
    if (r) identity = { userId: r.userId, fixedSubAccountId: r.subAccountId };
  }
  if (!identity) {
    // RFC 9728: tell the app where to sign in.
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: key ? "The token is invalid or expired. Sign in again." : "Sign in required." }, id: null },
      {
        status: 401,
        headers: {
          ...CORS,
          "WWW-Authenticate": `Bearer realm="asr-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"${key ? ', error="invalid_token"' : ""}`,
          "Access-Control-Expose-Headers": "WWW-Authenticate",
        },
      },
    );
  }
  const server = buildMcpServer(identity, origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(request);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export { handle as GET, handle as POST, handle as DELETE };
export const OPTIONS = preflight;
