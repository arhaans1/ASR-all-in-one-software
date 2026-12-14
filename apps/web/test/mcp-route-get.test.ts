import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const resolveApiToken = vi.fn();
vi.mock("@asr/db", () => ({
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@asr/core", () => ({
  isOAuthAccessToken: () => false,
  resolveApiToken: (...a: unknown[]) => resolveApiToken(...a),
  resolveOAuthToken: vi.fn(),
}));
const buildMcpServer = vi.fn();
vi.mock("@/lib/mcp", () => ({ buildMcpServer: (...a: unknown[]) => buildMcpServer(...a) }));

const { GET } = await import("../src/app/api/mcp/[[...token]]/route");
const ctx = { params: Promise.resolve({}) };

describe("GET /api/mcp", () => {
  beforeEach(() => {
    resolveApiToken.mockReset();
    buildMcpServer.mockReset();
  });

  it("answers 405 at once instead of opening an event stream that never closes", async () => {
    resolveApiToken.mockResolvedValue({ userId: "u1", subAccountId: "s1" });
    const res = await GET(new Request("https://app.test/api/mcp", { headers: { authorization: "Bearer k", accept: "text/event-stream" } }), ctx);
    expect(res.status).toBe(405);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("allow")).toContain("POST");
    expect(buildMcpServer).not.toHaveBeenCalled();
  });

  it("still asks a signed-out client to sign in", async () => {
    const res = await GET(new Request("https://app.test/api/mcp", { headers: { accept: "text/event-stream" } }), ctx);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });
});
