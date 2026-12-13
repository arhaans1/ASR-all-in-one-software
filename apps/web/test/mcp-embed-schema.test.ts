import { describe, expect, it, vi } from "vitest";

// The embed tools as a client sees them (tools/list): the inputs the server accepts are in the published schema.
vi.mock("server-only", () => ({}));
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { toolRegistrar } = await import("../src/lib/mcp/context");
const { embedTools } = await import("../src/lib/mcp/tools-embeds");

describe("embed tools in tools/list", () => {
  it("set_page_popups lists remove_main; embed_form lists buttons", async () => {
    const server = new McpServer({ name: "t", version: "1" });
    embedTools(toolRegistrar(server), {} as never);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    const props = (name: string) => Object.keys((tools.find((t) => t.name === name)?.inputSchema.properties ?? {}) as object);
    expect(props("set_page_popups")).toEqual(expect.arrayContaining(["page_id", "popups", "remove_main"]));
    expect(props("embed_form")).toEqual(expect.arrayContaining(["buttons", "popup_id"]));
    expect(props("list_page_popups")).toEqual(expect.arrayContaining(["with_numbers", "days"]));
    expect(props("list_page_buttons")).toEqual(expect.arrayContaining(["page_id"]));
    expect(props("embed_calendar")).toEqual(expect.arrayContaining(["mode", "popup_id", "popup", "buttons"]));
    expect(props("embed_order_form")).toEqual(expect.arrayContaining(["mode", "popup_id", "popup", "buttons"]));
    expect(props("set_button_action")).toEqual(expect.arrayContaining(["page_id", "buttons", "action"]));
    await client.close();
  });
});
