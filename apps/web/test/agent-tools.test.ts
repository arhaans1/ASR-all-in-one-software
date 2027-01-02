import { describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL ??= "postgres://nobody@localhost:1/none"; // nothing here runs a query
vi.mock("server-only", () => ({}));
import { accountTools, searchTools, toolParameters, VOICE_CHANGES, voiceActions } from "@/lib/agents/tools";

const claims = { sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" };
const sub = "00000000-0000-4000-8000-000000000002";
const tools = accountTools(claims, "https://app.example.com", sub);

describe("the app's actions for AI agents", () => {
  it("are the client-account tools only, with the account filled in", () => {
    expect(tools.size).toBeGreaterThan(300);
    for (const name of ["delete_agency", "set_agency_plan", "list_workspaces", "copy_funnel_to_account", "call_client_with_voice_agent", "update_ai_agent_training"]) expect(tools.has(name)).toBe(false);
    for (const t of tools.values()) expect(JSON.stringify(toolParameters(t.shape))).not.toContain("sub_account_id");
  });

  it("on calls: every change allowed by name exists and removes nothing; sending, publishing and deleting aren't there", async () => {
    for (const name of VOICE_CHANGES) expect(tools.get(name), name).toMatchObject({ readOnly: false, destructive: false });
    const a = voiceActions(claims, "https://app.example.com")({ subAccountId: sub });
    for (const name of ["send_message", "send_broadcast", "publish_page", "delete_contact", "refund_order", "create_doc", "nope"]) expect(await a.run(name, {})).toMatchObject({ ok: false, changes: false });
    const found = (await a.search("change the stage of a deal")).map((t) => t.name);
    expect(found).toContain("update_opportunity");
    expect((await a.search("")).length).toBe(0);
  });

  it("finds actions by plain words", () => {
    const first = (q: string) => searchTools(tools.values(), q, 5).map((t) => t.name);
    expect(first("list contacts tags")).toContain("list_tags");
    expect(first("create a task")).toContain("create_task");
    expect(first("appointments this week")).toContain("list_appointments");
  });
});
