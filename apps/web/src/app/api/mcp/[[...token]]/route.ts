import { resolveApiToken } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildMcpServer } from "@/lib/mcp";

export const dynamic = "force-dynamic";

/**
 * MCP endpoint (Streamable HTTP, stateless). Authenticate with an access key from
 * Pages → AI settings, either as "Authorization: Bearer <key>" or in the URL
 * (/api/mcp/<key>) for apps whose custom connectors only take a URL.
 */
async function handle(request: Request, { params }: { params: Promise<{ token?: string[] }> }) {
  const { token: path } = await params;
  const header = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const key = header ?? path?.[0];
  const identity = key ? await withAnon(getDatabase(), (tx) => resolveApiToken(tx, key)) : null;
  if (!identity) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Missing or invalid access key. Create one in Pages → AI settings." }, id: null },
      { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="asr-mcp"' } },
    );
  }
  const url = new URL(request.url);
  const origin = `${request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")}://${request.headers.get("x-forwarded-host") ?? url.host}`;
  const server = buildMcpServer(identity, origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export { handle as GET, handle as POST, handle as DELETE };
