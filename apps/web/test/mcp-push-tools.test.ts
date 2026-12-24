import { describe, expect, it, vi, beforeEach } from "vitest";

// list_my_push_devices / remove_my_push_device / send_test_push_notification with the core functions replaced
// (each person only sees their own devices: covered by the push_subscriptions policy in packages/db/test/rls.test.ts).
vi.mock("server-only", () => ({}));
const DEVICE = "11111111-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let devices = [{ id: DEVICE, label: "Chrome on Android", createdAt: "2026-12-01T10:00:00.000Z", lastSentAt: null as string | null, app: false }];
let configured = true;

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
    sendTestPush: async () => (calls.push(["test"]), { sent: devices.length, devices: devices.length }),
  };
});

const { pushTools } = await import("../src/lib/mcp/tools-push");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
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
});
