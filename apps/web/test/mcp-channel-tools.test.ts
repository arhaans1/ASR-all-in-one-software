import { beforeEach, describe, expect, it, vi } from "vitest";

// Conversations → Channels, WhatsApp templates and the email template library as MCP tools, with the core database
// functions replaced: who may do what (Conversations in the plan, admins, a number's own owner), and what each tool
// hands to the same functions the app's actions call.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const NUM = "22222222-2222-4333-8444-555555555555";
const TPL = "33333333-2222-4333-8444-555555555555";
const FOLDER = "44444444-2222-4333-8444-555555555555";
const CONTACT = "55555555-2222-4333-8444-555555555555";
const WF = "66666666-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let numberOwner: string | null = "someone-else";
let inbound = { enabled: false, forwardTo: null as string | null, createContacts: false, accountAddress: "reply@x" };
const template = () => ({
  id: TPL,
  name: "order_update",
  language: "en",
  category: "UTILITY",
  status: "rejected",
  body: "Hi {{1}}",
  bodyExamples: ["Asha"],
  headerText: null,
  headerExample: null,
  footer: "Thanks",
  buttons: [],
});

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const log = (...a: unknown[]) => void calls.push(a);
  return {
    ...real,
    // Channels
    disconnectChannel: async (_tx: unknown, sub: string, kind: string) => log("disconnect", sub, kind),
    releaseEmbeddedChannel: async (_tx: unknown, sub: string) => log("release", sub),
    retrySubAccountRegistration: async (_tx: unknown, sub: string, o: unknown) => (log("register", sub, o), { registered: true, reason: null }),
    getWhatsAppQrNumber: async (_tx: unknown, _sub: string, id: string) => (id === NUM ? { id: NUM, ownerUserId: numberOwner } : null),
    removeWhatsAppQrChannel: async (_tx: unknown, sub: string, id: string) => log("remove", sub, id),
    setDefaultWhatsAppQr: async (_tx: unknown, sub: string, id: string) => log("default", sub, id),
    setWhatsAppQrOwner: async (_tx: unknown, sub: string, id: string, owner: string | null) => log("owner", sub, id, owner),
    setWhatsAppQrCreateContacts: async (_tx: unknown, id: string, on: boolean) => log("create-contacts", id, on),
    listWhatsAppGroups: async (_tx: unknown, scope: unknown, id: string) => (log("groups", scope, id), [{ jid: "1@g.us", name: "Batch 1", size: 30, contactId: null, on: false }]),
    saveWhatsAppGroups: async (_tx: unknown, _scope: unknown, id: string, picks: unknown) => (log("save-groups", id, picks), { on: 1, off: 0 }),
    turnOffWhatsAppGroup: async (_tx: unknown, _scope: unknown, id: string) => log("group-off", id),
    // WhatsApp templates
    getTemplate: async (_tx: unknown, _sub: string, id: string) => (id === TPL ? template() : null),
    saveTemplateDraft: async (_tx: unknown, _scope: unknown, id: string, input: unknown) => log("save-template", id, input),
    submitTemplate: async () => (log("submit"), "pending"),
    deleteTemplateAtMeta: async (_tx: unknown, t: { id: string }) => log("delete-at-meta", t.id),
    deleteTemplate: async (_tx: unknown, sub: string, id: string) => log("delete-template", sub, id),
    renameTemplateFolder: async (_tx: unknown, _sub: string, id: string, name: string) => log("rename-folder", id, name),
    moveTemplateFolder: async (_tx: unknown, _sub: string, id: string, parent: string | null) => log("move-folder", id, parent),
    moveTemplatesIntoFolder: async (_tx: unknown, _sub: string, ids: string[], folder: string | null) => (log("move-templates", ids, folder), ids.length),
    // Email templates, reply settings, webhook URL
    duplicateEmailTemplate: async (_tx: unknown, scope: { userId: string }, id: string) => (log("dup-email", scope.userId, id), "copy-id"),
    deleteEmailTemplate: async (_tx: unknown, sub: string, id: string) => log("delete-email", sub, id),
    emailSendingOverview: async () => ({ inbound }),
    saveEmailInbound: async (_tx: unknown, _sub: string, input: { enabled: boolean; forwardTo: string; createContacts: boolean }) => {
      log("inbound", input);
      inbound = { ...inbound, enabled: input.enabled, forwardTo: input.forwardTo || null, createContacts: input.createContacts };
    },
    regenerateInboundKey: async (_tx: unknown, _sub: string, id: string) => (log("rekey", id), "newkey123"),
  };
});

const { channelTools } = await import("../src/lib/mcp/tools-channels");
const { whatsappTools } = await import("../src/lib/mcp/tools-whatsapp");
const { emailTools } = await import("../src/lib/mcp/tools-email");
const { emailSettingsTools } = await import("../src/lib/mcp/tools-email-settings");
const { engageTools } = await import("../src/lib/mcp/tools-engage");

type Run = (args: Record<string, unknown>) => Promise<unknown>;
function setup(level = "admin", modules: string[] = ["contacts", "conversations", "automations"]) {
  const tools = new Map<string, Run>();
  const tool = ((name: string, _d: string, _i: unknown, run: Run) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "me",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, scope: { agencyId: "a", subAccountId: SUB, userId: "me" } }),
  };
  const logout = vi.fn(async (id: string) => void calls.push(["logout", id]));
  channelTools(tool, ctx as never, { worker: () => ({ logout }) as never });
  whatsappTools(tool, ctx as never);
  emailTools(tool, ctx as never);
  emailSettingsTools(tool, ctx as never, { ses: () => null });
  engageTools(tool, ctx as never);
  return (name: string) => {
    const run = tools.get(name);
    if (!run) throw new Error(`no tool ${name}`);
    return run;
  };
}

describe("MCP channel tools", () => {
  beforeEach(() => {
    calls.length = 0;
    numberOwner = "someone-else";
    inbound = { enabled: false, forwardTo: null, createContacts: false, accountAddress: "reply@x" };
  });

  it("disconnects a channel; the WhatsApp API number is released from ASR's app first, for admins only", async () => {
    await setup()("disconnect_channel")({ channel: "whatsapp" });
    expect(calls).toEqual([["release", SUB], ["disconnect", SUB, "whatsapp"]]);
    calls.length = 0;
    await setup("user")("disconnect_channel")({ channel: "imap" });
    expect(calls).toEqual([["disconnect", SUB, "imap"]]);
  });

  it("needs Conversations in the plan", async () => {
    await expect(setup("admin", ["contacts"])("disconnect_channel")({ channel: "chat" })).rejects.toThrow(/Conversations/);
    expect(calls).toEqual([]);
  });

  it("removes a WhatsApp (QR) number for its owner or an admin, logging the phone out first", async () => {
    await expect(setup("user")("remove_whatsapp_number")({ whatsapp_number_id: NUM })).rejects.toThrow(/only your own/);
    expect(calls).toEqual([]);
    numberOwner = "me";
    await setup("user")("remove_whatsapp_number")({ whatsapp_number_id: NUM });
    expect(calls).toEqual([["logout", NUM], ["remove", SUB, NUM]]);
    numberOwner = "someone-else";
    calls.length = 0;
    await setup()("remove_whatsapp_number")({ whatsapp_number_id: NUM });
    expect(calls).toEqual([["logout", NUM], ["remove", SUB, NUM]]);
  });

  it("a WhatsApp (QR) number's owner or an admin chooses whether unknown senders become contacts", async () => {
    const args = { whatsapp_number_id: NUM, create_contacts: true };
    await expect(setup("user")("set_whatsapp_number_create_contacts")(args)).rejects.toThrow(/change only your own/);
    expect(calls).toEqual([]);
    numberOwner = "me";
    expect(await setup("user")("set_whatsapp_number_create_contacts")(args)).toEqual({ ok: true, create_contacts: true });
    numberOwner = "someone-else";
    await setup()("set_whatsapp_number_create_contacts")({ ...args, create_contacts: false });
    expect(calls).toEqual([["create-contacts", NUM, true], ["create-contacts", NUM, false]]);
  });

  it("default number, owner and registration retry are for admins", async () => {
    for (const [name, args] of [
      ["set_default_whatsapp_number", { whatsapp_number_id: NUM }],
      ["set_whatsapp_number_owner", { whatsapp_number_id: NUM, owner_user_id: null }],
      ["retry_whatsapp_registration", {}],
    ] as const) {
      await expect(setup("user")(name)(args)).rejects.toThrow(/Only admins/);
    }
    expect(calls).toEqual([]);
    const s = setup();
    await s("set_default_whatsapp_number")({ whatsapp_number_id: NUM });
    await s("set_whatsapp_number_owner")({ whatsapp_number_id: NUM, owner_user_id: null });
    expect(await s("retry_whatsapp_registration")({ pin: "123456" })).toEqual({ registered: true, reason: null });
    expect(calls).toEqual([["default", SUB, NUM], ["owner", SUB, NUM, null], ["register", SUB, { pin: "123456" }]]);
  });

  it("lists and saves a number's groups, and turns one off, as the person", async () => {
    const s = setup("user");
    expect(await s("list_whatsapp_groups")({ whatsapp_number_id: NUM })).toEqual([{ jid: "1@g.us", name: "Batch 1", size: 30, contactId: null, on: false }]);
    expect(await s("save_whatsapp_groups")({ whatsapp_number_id: NUM, groups: [{ jid: "1@g.us", name: "Batch 1" }] })).toEqual({ on: 1, off: 0 });
    await s("turn_off_whatsapp_group")({ contact_id: CONTACT });
    expect(calls).toEqual([
      ["groups", { agencyId: "a", subAccountId: SUB, userId: "me" }, NUM],
      ["save-groups", NUM, [{ jid: "1@g.us", name: "Batch 1" }]],
      ["group-off", CONTACT],
    ]);
  });
});

describe("MCP WhatsApp template tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("updates only what's passed and submits it again", async () => {
    const r = await setup()("update_whatsapp_template")({ template_id: TPL, body: "Hello {{1}}, your order shipped", submit: true });
    expect(r).toMatchObject({ id: TPL, status: "pending" });
    expect(calls[0]).toEqual([
      "save-template",
      TPL,
      { name: "order_update", language: "en", category: "UTILITY", body: "Hello {{1}}, your order shipped", bodyExamples: ["Asha"], headerText: "", headerExample: "", footer: "Thanks", buttons: [] },
    ]);
    expect(calls[1]).toEqual(["submit"]);
  });

  it("deletes at Meta first, then here; admins only", async () => {
    await expect(setup("user")("delete_whatsapp_template")({ template_id: TPL })).rejects.toThrow(/Only admins/);
    await setup()("delete_whatsapp_template")({ template_id: TPL });
    expect(calls).toEqual([["delete-at-meta", TPL], ["delete-template", SUB, TPL]]);
  });

  it("renames and moves a folder, and moves templates into one", async () => {
    const s = setup();
    await s("update_whatsapp_template_folder")({ folder_id: FOLDER, name: "Orders", parent_id: null });
    expect(await s("move_whatsapp_templates")({ template_ids: [TPL], folder_id: FOLDER })).toEqual({ moved: 1 });
    expect(calls).toEqual([["rename-folder", FOLDER, "Orders"], ["move-folder", FOLDER, null], ["move-templates", [TPL], FOLDER]]);
  });
});

describe("MCP email template, reply and webhook tools", () => {
  beforeEach(() => {
    calls.length = 0;
    inbound = { enabled: false, forwardTo: null, createContacts: false, accountAddress: "reply@x" };
  });

  it("duplicates and deletes an email template for people with Conversations or Automations", async () => {
    const s = setup("user");
    expect(await s("duplicate_email_template")({ template_id: TPL })).toEqual({ id: "copy-id", url: `https://crm.example.test/s/${SUB}/broadcasts/templates/copy-id` });
    await s("delete_email_template")({ template_id: TPL });
    expect(calls).toEqual([["dup-email", "me", TPL], ["delete-email", SUB, TPL]]);
    await expect(setup("user", ["contacts"])("delete_email_template")({ template_id: TPL })).rejects.toThrow(/Conversations or Automations/);
  });

  it("changes only the reply settings passed (admins)", async () => {
    await expect(setup("user")("update_email_reply_settings")({ enabled: true })).rejects.toThrow(/Only admins/);
    const r = await setup()("update_email_reply_settings")({ enabled: true, forward_to: "owner@biz.in" });
    expect(calls).toEqual([["inbound", { enabled: true, forwardTo: "owner@biz.in", createContacts: false }]]);
    expect(r).toMatchObject({ enabled: true, forwardTo: "owner@biz.in", createContacts: false });
    await expect(setup()("update_email_reply_settings")({})).rejects.toThrow(/at least one/);
  });

  it("gives an automation's inbound webhook a new URL", async () => {
    expect(await setup()("regenerate_workflow_webhook")({ workflow_id: WF })).toEqual({ webhook_url: "https://crm.example.test/api/hooks/workflows/newkey123" });
    expect(calls).toEqual([["rekey", WF]]);
  });
});
