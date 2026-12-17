import { beforeEach, describe, expect, it, vi } from "vitest";

// Member chat's MCP tools with the core functions replaced: settings go to the portal given (the first when left out),
// admins only for changes, reports filtered to the portal, and there is no tool that reads or sends messages.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const OTHER_PORTAL = "22222222-2222-4333-8444-555555555555";
const REPORT = "33333333-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let level = "admin";

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getMemberPortal: async (_tx: unknown, _s: string, id: string) => (id === OTHER_PORTAL ? { id } : null),
    setPortalScope: async () => {},
    getMemberChatSettings: async (_tx: unknown, _s: string, portalId: string) => ({ enabled: true, groupMode: "team", communityId: "c", portalId }),
    setMemberChatSettings: async (...args: unknown[]) => {
      calls.push({ name: "setMemberChatSettings", args: args.slice(1) });
      return { enabled: false, groupMode: "off", communityId: "c", portalId: args[3] };
    },
    memberChatStats: async (...args: unknown[]) => {
      calls.push({ name: "memberChatStats", args: args.slice(1) });
      return { conversations: 2, groups: 1, messages_7d: 5, messages_30d: 9, active_members_7d: 3, open_reports: 1 };
    },
    listMemberChatReports: async () => [
      { id: REPORT, portal_id: SUB, reason: "spam", note: "Keeps selling", snapshot: null, status: "open", thread_kind: "dm", about_message: false, reporter_name: "A", reported_name: "B" },
      { id: "x", portal_id: OTHER_PORTAL, reason: "other", note: null, snapshot: "hi", status: "open", thread_kind: "group", about_message: true, reporter_name: "C", reported_name: null },
    ],
    resolveMemberChatReport: async (...args: unknown[]) => {
      calls.push({ name: "resolveMemberChatReport", args: args.slice(1) });
      return args[1] === REPORT;
    },
  };
});

const { communityMessageTools } = await import("../src/lib/mcp/tools-community-messages");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules: ["community"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  communityMessageTools(tool, ctx as never);
  return { run: (name: string) => tools.get(name)!, names: [...tools.keys()] };
}

beforeEach(() => {
  calls.length = 0;
  level = "admin";
});

describe("MCP member chat tools", () => {
  it("offers settings, counts and reports, and nothing that reads or sends messages", () => {
    const { names } = setup();
    expect(names.sort()).toEqual(["get_member_chat_settings", "get_member_chat_stats", "list_member_chat_reports", "resolve_member_chat_report", "set_member_chat_settings"]);
  });

  it("reads and sets the settings for the portal given, or the first", async () => {
    const { run } = setup();
    expect(await run("get_member_chat_settings")({})).toMatchObject({ enabled: true, group_mode: "team", portal_id: SUB });
    await run("set_member_chat_settings")({ portal_id: OTHER_PORTAL, group_mode: "off" });
    expect(calls[0]).toEqual({ name: "setMemberChatSettings", args: [SUB, { enabled: undefined, groupMode: "off" }, OTHER_PORTAL] });
    await expect(run("set_member_chat_settings")({})).rejects.toThrow(/enabled, group_mode/);
    await expect(run("get_member_chat_settings")({ portal_id: "44444444-2222-4333-8444-555555555555" })).rejects.toThrow(/No community/);
  });

  it("lets only admins change the settings", async () => {
    level = "user";
    await expect(setup().run("set_member_chat_settings")({ enabled: false })).rejects.toThrow(/admins/);
    expect(calls).toHaveLength(0);
  });

  it("counts for one portal or all, and lists reports for the portal asked", async () => {
    const { run } = setup();
    await run("get_member_chat_stats")({});
    expect(calls[0]!.args).toEqual([SUB, null]);
    const r = (await run("list_member_chat_reports")({ portal_id: SUB, status: "open", limit: 50 })) as { reports: { id: string; reason_label: string }[] };
    expect(r.reports.map((x) => x.id)).toEqual([REPORT]);
    expect(r.reports[0]!.reason_label).toBe("Spam");
  });

  it("resolves a report, and says when there's none", async () => {
    const { run } = setup();
    expect(await run("resolve_member_chat_report")({ report_id: REPORT, status: "resolved", note: "Warned" })).toEqual({ id: REPORT, status: "resolved" });
    expect(calls[0]!.args).toEqual([REPORT, "resolved", "Warned"]);
    await expect(run("resolve_member_chat_report")({ report_id: "55555555-2222-4333-8444-555555555555", status: "dismissed" })).rejects.toThrow(/no such report/);
  });
});
