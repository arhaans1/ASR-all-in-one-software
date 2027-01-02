import { describe, expect, it, vi, beforeEach } from "vitest";

// list_my_push_devices / remove_my_push_device / send_test_push_notification with the core functions replaced
// (each person only sees their own devices: covered by the push_subscriptions policy in packages/db/test/rls.test.ts).
vi.mock("server-only", () => ({}));
const DEVICE = "11111111-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let devices = [{ id: DEVICE, label: "Chrome on Android", createdAt: "2026-12-01T10:00:00.000Z", lastSentAt: null as string | null, app: false }];
let configured = true;
const SUB = "22222222-2222-4333-8444-555555555555";

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    pushEnabled: () => configured,
    listPushDevices: async () => devices,
    removePushDevice: async (_tx: unknown, by: { id: string }) => {
      calls.push(["remove", by]);
      const had = devices.some((d) => d.id === by.id);
      devices = devices.filter((d) => d.id !== by.id);
      return had;
    },
    getMyNotificationSettings: async () => [{ type: "note_mention", channels: { push: true, email: false, inApp: true }, own: true }],
    getNotificationDefaults: async (_tx: unknown, sub: string, level: string) => (calls.push(["defaults", sub, level]), [{ type: "note_mention", channels: { push: true, email: true, inApp: true }, own: false }]),
    setMyNotificationSettings: async (_tx: unknown, userId: string, changes: unknown) => void calls.push(["mine", userId, changes]),
    resetMyNotificationSettings: async () => void calls.push(["reset mine"]),
    setNotificationDefaults: async (_tx: unknown, scope: unknown, level: string, changes: unknown) => void calls.push(["set", scope, level, changes]),
    resetNotificationDefaults: async (_tx: unknown, scope: unknown, level: string) => void calls.push(["reset", scope, level]),
    sendTestPush: async () => (calls.push(["test"]), { sent: devices.length, devices: devices.length }),
  };
});

const { pushTools } = await import("../src/lib/mcp/tools-push");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account: async (id: string) => ({ scope: { agencyId: "a", subAccountId: id } }) };
  pushTools(tool, ctx as never);
  return { run: (n: string, a: Record<string, unknown> = {}) => tools.get(n)!(a) };
}

describe("MCP push notification tools", () => {
  beforeEach(() => {
    calls.length = 0;
    configured = true;
    devices = [{ id: DEVICE, label: "Chrome on Android", createdAt: "2026-12-01T10:00:00.000Z", lastSentAt: null, app: false }];
  });

  it("lists the person's devices and where to turn them on", async () => {
    expect(await setup().run("list_my_push_devices")).toEqual({
      enabled_on_server: true,
      settings_url: "https://crm.example.test/account/notifications",
      devices: [{ id: DEVICE, type: "browser", label: "Chrome on Android", added_at: "2026-12-01T10:00:00.000Z", last_notified_at: null }],
    });
  });

  it("sends a test, and explains when there's nothing to send to", async () => {
    const t = setup();
    expect(await t.run("send_test_push_notification")).toEqual({ devices: 1, reached: 1 });
    devices = [];
    await expect(t.run("send_test_push_notification")).rejects.toThrow(/no devices yet/);
    configured = false;
    await expect(t.run("send_test_push_notification")).rejects.toThrow(/aren't set up/);
  });

  it("removes a device, and says when the id isn't one of theirs", async () => {
    const t = setup();
    expect(await t.run("remove_my_push_device", { device_id: DEVICE })).toEqual({ removed: true });
    await expect(t.run("remove_my_push_device", { device_id: DEVICE })).rejects.toThrow(/not found/);
    expect(calls).toEqual([["remove", { id: DEVICE }], ["remove", { id: DEVICE }]]);
  });

  it("reads and changes the person's own settings by type", async () => {
    const t = setup();
    expect(await t.run("get_my_notification_settings")).toEqual({
      settings: [{ type: "note_mention", label: "Mentions in notes", push: true, email: false, in_app: true, changed: true }],
      settings_url: "https://crm.example.test/account/notifications#types",
    });
    await t.run("set_my_notification_settings", { changes: [{ type: "note_mention", in_app: false }], reset: true });
    expect(calls).toEqual([["reset mine"], ["mine", "u", [{ type: "note_mention", inApp: false }]]]);
    calls.length = 0;
    await t.run("set_my_notification_settings", { changes: [{ type: "sale", sound: false }] });
    expect(calls).toEqual([["mine", "u", [{ type: "sale", sound: false }]]]);
    await expect(t.run("set_my_notification_settings", {})).rejects.toThrow(/Pass changes/);
  });

  it("reads and changes an account's defaults at either level", async () => {
    const t = setup();
    expect(await t.run("get_notification_defaults", { sub_account_id: SUB, level: "agency" })).toMatchObject({ level: "agency", settings: [{ type: "note_mention", email: true, changed: false }] });
    calls.length = 0;
    await t.run("set_notification_defaults", { sub_account_id: SUB, level: "account", changes: [{ type: "note_mention", email: false }] });
    expect(calls).toEqual([["set", { agencyId: "a", subAccountId: SUB }, "account", [{ type: "note_mention", email: false }]], ["defaults", SUB, "account"]]);
  });
});
