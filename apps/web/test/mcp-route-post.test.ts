import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

// The MCP route answers every call with one JSON response that ends (enableJsonResponse, stateless): no event
// stream is left open to run into Vercel's 300-second limit (docs/ARCHITECTURE.md, apps/web/src/app/api/mcp).
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", () => ({
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@asr/core", () => ({
  isOAuthAccessToken: () => false,
  resolveApiToken: async () => ({ userId: "u1", subAccountId: "s1" }),
  resolveOAuthToken: vi.fn(),
}));
vi.mock("@/lib/mcp", () => ({
  buildMcpServer: () => {
    const server = new McpServer({ name: "test", version: "1" });
    server.registerTool("echo", { description: "Echo", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text }] }));
    return server;
  },
}));

const route = await import("../src/app/api/mcp/[[...token]]/route");
const ctx = { params: Promise.resolve({}) };
const headers = { authorization: "Bearer k", accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2025-06-18" };
const post = (body: unknown) => route.POST(new Request("https://app.test/api/mcp", { method: "POST", headers, body: JSON.stringify(body) }), ctx);

/** Reads the whole body, failing if the response doesn't end within a second (a stream left open would hang here). */
async function readAll(res: Response) {
  const text = await Promise.race([res.text(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("response never ended")), 1000))]);
  return text;
}

describe("POST /api/mcp", () => {
  it("answers initialize, tools/list and tools/call with one JSON response each that ends", async () => {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.status).toBe(200);
    expect(init.headers.get("content-type")).toContain("application/json");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    expect(JSON.parse(await readAll(init)).result.serverInfo.name).toBe("test");

    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list.headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(await readAll(list)).result.tools.map((t: { name: string }) => t.name)).toEqual(["echo"]);

    const call = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } });
    expect(call.headers.get("content-type")).toContain("application/json");
    expect(call.headers.get("access-control-allow-origin")).toBeTruthy();
    expect(JSON.parse(await readAll(call)).result.content).toEqual([{ type: "text", text: "hi" }]);
  });

  it("answers a notification with 202 and no body", async () => {
    const res = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
    expect(await readAll(res)).toBe("");
  });

  it("answers DELETE at once (there are no sessions to end)", async () => {
    const res = await route.DELETE(new Request("https://app.test/api/mcp", { method: "DELETE", headers }), ctx);
    expect(res.status).toBeLessThan(500);
    await readAll(res);
  });
});
