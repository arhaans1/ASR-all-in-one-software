import { beforeEach, describe, expect, it, vi } from "vitest";

// Broadcast tools, with the core database functions replaced: the Conversations module check, what is merged into
// the stored draft, and what goes to the send / test / resend / duplicate / delete functions.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const BC = "22222222-2222-4333-8444-555555555555";
const TPL = "33333333-2222-4333-8444-555555555555";
const LIST = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const stored = () => ({
  id: BC,
  name: "Diwali offer",
  channel: "email",
  status: "draft",
  template: null,
  subject: "Our Diwali offer",
  body: "Hi {{contact.first_name | there}}",
  design: null,
  templateId: null,
  audience: { tags: ["lead"], excludeTags: [], smartListId: null, resend: null, contactIds: null },
  abTest: null,
  failed: [],
});
let current: ReturnType<typeof stored> | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getBroadcast: async (_tx: unknown, _sub: string, id: string) => (id === BC ? current : null),
    getEmailTemplate: async (_tx: unknown, _sub: string, id: string) => (id === TPL ? { id: TPL, name: "Festive", subject: "Festive subject", design: { blocks: [] } } : null),
    createBroadcast: async (_tx: unknown, scope: { subAccountId: string }, name: string) => (calls.push(["create", scope.subAccountId, name]), (current = { ...stored(), name, subject: "", audience: { tags: [], excludeTags: [], smartListId: null, resend: null, contactIds: null } }), BC),
    saveBroadcast: async (_tx: unknown, sub: string, id: string, input: unknown) => void calls.push(["save", sub, id, input]),
    audienceSize: async () => 42,
    broadcastEmailStats: async () => ({ sent: 10, delivered: 9, opened: 4, clicked: 1, bounced: 1, unsubscribed: 0 }),
    broadcastAbStats: async () => ({ variants: [], waiting: 0 }),
    startBroadcast: async (_tx: unknown, sub: string, id: string, origin: string, at: Date | null) => (calls.push(["start", sub, id, origin, at?.toISOString() ?? null]), 42),
    sendBroadcastTest: async (_tx: unknown, _run: unknown, scope: unknown, id: string, to: string) => (calls.push(["test", scope, id, to]), { sent: [to] }),
    cancelBroadcast: async (_tx: unknown, id: string) => void calls.push(["cancel", id]),
    deleteBroadcast: async (_tx: unknown, sub: string, id: string) => void calls.push(["delete", sub, id]),
    createResendBroadcast: async (_tx: unknown, _scope: unknown, id: string, who: string) => (calls.push(["resend", id, who]), "resend-id"),
    duplicateBroadcast: async (_tx: unknown, _scope: unknown, id: string) => (calls.push(["duplicate", id]), "copy-id"),
  };
});

const { broadcastTools } = await import("../src/lib/mcp/tools-broadcasts");

function setup(modules: string[] = ["contacts", "conversations"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  broadcastTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP broadcast tools", () => {
  beforeEach(() => {
    calls.length = 0;
    current = stored();
  });

  it("creates a draft with its content and audience, and says how many it would go to", async () => {
    current = null;
    const r = await setup()("create_broadcast")({
      name: "Webinar invite",
      subject: "Join us live",
      body: "Hi {{contact.first_name}}",
      audience: { tags: ["webinar"], exclude_tags: ["customer"], smart_list_id: LIST },
      ab_test: { subject: "Last chance", body: "", test_percent: 20, winner_by: "opens", wait_hours: 4 },
    });
    expect(r).toEqual({ id: BC, audience: 42, url: `https://crm.example.test/s/${SUB}/broadcasts/${BC}` });
    expect(calls[0]).toEqual(["create", SUB, "Webinar invite"]);
    expect(calls[1]).toEqual([
      "save",
      SUB,
      BC,
      {
        name: "Webinar invite",
        channel: "email",
        template: null,
        subject: "Join us live",
        body: "Hi {{contact.first_name}}",
        design: null,
        templateId: null,
        audience: { tags: ["webinar"], excludeTags: ["customer"], smartListId: LIST, contactIds: null, resend: null },
        abTest: { subject: "Last chance", body: "", testPercent: 20, winnerBy: "opens", waitHours: 4 },
      },
    ]);
  });

  it("update keeps what isn't passed, and an email template brings its design and subject", async () => {
    await setup()("update_broadcast")({ broadcast_id: BC, email_template_id: TPL });
    expect(calls[0]).toMatchObject(["save", SUB, BC, { name: "Diwali offer", subject: "Festive subject", design: { blocks: [] }, templateId: TPL, audience: { tags: ["lead"] } }]);
    calls.length = 0;
    current = { ...stored(), design: { blocks: [] } as never, templateId: TPL as never };
    await setup()("update_broadcast")({ broadcast_id: BC, body: "Plain again" });
    expect(calls[0]).toMatchObject(["save", SUB, BC, { body: "Plain again", design: null, templateId: null }]);
    await expect(setup()("update_broadcast")({ broadcast_id: TPL, name: "x" })).rejects.toThrow(/No broadcast/);
    await expect(setup()("update_broadcast")({ broadcast_id: BC, email_template_id: LIST })).rejects.toThrow(/No email template/);
  });

  it("WhatsApp broadcasts take an approved template", async () => {
    await setup()("update_broadcast")({ broadcast_id: BC, channel: "whatsapp", template: { name: "diwali_offer", language: "en", params: ["{{contact.first_name}}"], header: "", url_buttons: [] } });
    expect(calls[0]).toMatchObject(["save", SUB, BC, { channel: "whatsapp", template: { name: "diwali_offer", language: "en", params: ["{{contact.first_name}}"], header: "", urlButtons: [] } }]);
  });

  it("reads one broadcast with its results, sends, schedules, tests, cancels, resends, duplicates and deletes", async () => {
    expect(await setup()("get_broadcast")({ broadcast_id: BC })).toMatchObject({ id: BC, designed: false, stats: { opened: 4 }, url: `https://crm.example.test/s/${SUB}/broadcasts/${BC}` });
    expect(await setup()("send_broadcast")({ broadcast_id: BC })).toMatchObject({ recipients: 42, scheduledAt: null });
    await setup()("send_broadcast")({ broadcast_id: BC, scheduled_at: "2027-01-05T10:00:00+05:30" });
    expect(await setup()("send_broadcast_test")({ broadcast_id: BC, to: "me@example.com" })).toEqual({ sent: ["me@example.com"] });
    await setup()("cancel_broadcast")({ broadcast_id: BC });
    expect(await setup()("resend_broadcast")({ broadcast_id: BC, who: "not_clicked" })).toMatchObject({ id: "resend-id" });
    expect(await setup()("duplicate_broadcast")({ broadcast_id: BC })).toMatchObject({ id: "copy-id" });
    await setup()("delete_broadcast")({ broadcast_id: BC });
    expect(calls).toEqual([
      ["start", SUB, BC, "https://crm.example.test", null],
      ["start", SUB, BC, "https://crm.example.test", "2027-01-05T04:30:00.000Z"],
      ["test", { subAccountId: SUB, userId: "u" }, BC, "me@example.com"],
      ["cancel", BC],
      ["resend", BC, "not_clicked"],
      ["duplicate", BC],
      ["delete", SUB, BC],
    ]);
    await expect(setup()("delete_broadcast")({ broadcast_id: TPL })).rejects.toThrow(/No broadcast/);
  });

  it("needs Conversations", async () => {
    await expect(setup(["contacts"])("get_broadcast")({ broadcast_id: BC })).rejects.toThrow(/Conversations & Broadcasts isn't turned on/);
    await expect(setup(["contacts"])("send_broadcast")({ broadcast_id: BC })).rejects.toThrow(/Conversations & Broadcasts isn't turned on/);
  });
});
