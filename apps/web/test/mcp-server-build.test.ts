import { describe, expect, it, vi } from "vitest";

// Building the whole MCP server registers every tool once: a second tool with the same name throws here, which in
// the app takes the whole connector down for everyone.
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => ({}) }));

describe("MCP server", () => {
  it("registers every tool under a unique name", async () => {
    const { buildMcpServer } = await import("@/lib/mcp");
    const server = buildMcpServer({ userId: "11111111-2222-4333-8444-555555555555" }, "https://app.example");
    const names = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
    expect(names.length).toBeGreaterThan(300);
    for (const name of ["create_website_page", "create_page_in_website", "update_page_settings", "get_website_stats", "publish_website"]) expect(names).toContain(name);
  });

  it("keeps old access keys to their page tools", async () => {
    const { buildMcpServer } = await import("@/lib/mcp");
    const server = buildMcpServer({ userId: "11111111-2222-4333-8444-555555555555", fixedSubAccountId: "22222222-2222-4333-8444-555555555555" }, "https://app.example");
    expect(Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools)).toHaveLength(12);
  });
});
