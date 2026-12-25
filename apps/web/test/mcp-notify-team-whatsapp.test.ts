import { beforeEach, describe, expect, it, vi } from "vitest";

// "Notify team" on WhatsApp through MCP: the step's fields in create_workflow / update_workflow_step, and team phone numbers.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const AG = "44444444-2222-4333-8444-555555555555";
const WF = "22222222-2222-4333-8444-555555555555";
const ASHA = "55555555-2222-4333-8444-555555555555";
const NEHA = "66666666-2222-4333-8444-555555555555";
const NUMBER = "77777777-2222-4333-8444-555555555555";
let saved: { steps: Record<string, unknown>[] } | null = null;
let phoneSet: unknown[] | null = null;
const phones = new Map([
  [ASHA, { userId: ASHA, hasPhone: true, phone: "+919811113333", canEdit: true, sameAs: [] }],
  [NEHA, { userId: NEHA, hasPhone: false, phone: null, canEdit: false, sameAs: [] }],
]);
vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  createWorkflow: async () => WF,
  saveWorkflow: async (_tx: unknown, _s: string, _id: string, input: never) => void (saved = input),
  listAccountPeople: async () => [{ userId: ASHA, name: "Asha" }, { userId: NEHA, name: "Neha" }],
  listSubAccountTeam: async () => [{ userId: ASHA, name: "Asha", role: "user" }],
  teamPhones: async () => phones,
  setTeamMemberPhone: async (_tx: unknown, place: { agencyId: string; subAccountId?: string }, user: string, phone: string) => ((phoneSet = [place.agencyId, place.subAccountId ?? null, user, phone]), phone.replace(/ /g, "")),
}));
const { emailTools } = await import("../src/lib/mcp/tools-email");
const { crmTools } = await import("../src/lib/mcp/tools-crm");
const { moreTools } = await import("../src/lib/mcp/tools-more");
const { adminExtraTools } = await import("../src/lib/mcp/tools-admin-extras");

const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
const ctx = {
  userId: "u",
  origin: "https://crm.example.test",
  as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  account: async () => ({ level: "admin", modules: ["automations"], scope: { agencyId: AG, subAccountId: SUB, userId: "u" } }),
} as never;
for (const add of [emailTools, crmTools, moreTools, adminExtraTools]) add(tool, ctx);
const call = (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
const notify = (over: Record<string, unknown>) =>
  call("create_workflow", { name: "Alert", trigger: { type: "contact_created" }, steps: [{ type: "notify_team", recipients: ["host", "phones"], phones: "+91 98111 14444", subject: "New booking", body: "Hi {{recipient.first_name}}", ...over }] });

describe("MCP: Notify team on WhatsApp", () => {
  beforeEach(() => {
    saved = null;
    phoneSet = null;
  });

  it("sets the channel, provider, number, backup, template and variables", async () => {
    const step = { channel: "both", whatsappVia: "api", whatsappNumber: NUMBER, whatsappBackup: "qr", template: "team_booking", language: "en_US", params: ["{{recipient.first_name}}", "{{lead.details}}"], header: "New", urlButtons: [{ index: 0, param: "x" }] };
    await notify(step);
    expect(saved!.steps[0]).toMatchObject({ type: "notify_team", recipients: ["host", "phones"], phones: "+91 98111 14444", ...step });
  });

  it("starts with the default QR number, no backup and no template, and refuses values that aren't choices", async () => {
    await notify({ channel: "whatsapp" });
    expect(saved!.steps[0]).toMatchObject({ whatsappVia: "qr", whatsappNumber: "default", whatsappBackup: "none", template: "" });
    await expect(notify({ channel: "whatsapp", whatsappVia: "sms" })).rejects.toThrow(/whatsappVia/);
    await expect(notify({ channel: "whatsapp", whatsappNumber: "my phone" })).rejects.toThrow(/whatsappNumber/);
  });

  it("shows who has a phone number, and sets one for the account's or the agency's team", async () => {
    expect(await call("list_account_people", {})).toEqual([
      { id: ASHA, name: "Asha", is_me: false, has_phone: true, phone: "+919811113333", can_set_phone: true },
      { id: NEHA, name: "Neha", is_me: false, has_phone: false, phone: null, can_set_phone: false },
    ]);
    expect(await call("list_team", {})).toEqual([{ userId: ASHA, name: "Asha", role: "user", has_phone: true, phone: "+919811113333", can_set_phone: true }]);
    expect(await call("set_team_member_phone", { user_id: ASHA, phone: "+91 98111 15555" })).toEqual({ user_id: ASHA, phone: "+919811115555" });
    expect(phoneSet).toEqual([AG, SUB, ASHA, "+91 98111 15555"]);
    expect(await tools.get("set_agency_member_phone")!({ agency_id: AG, user_id: ASHA, phone: "" })).toEqual({ user_id: ASHA, phone: null });
    expect(phoneSet).toEqual([AG, null, ASHA, ""]);
  });
});
