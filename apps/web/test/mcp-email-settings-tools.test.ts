import { beforeEach, describe, expect, it, vi } from "vitest";

// get_email_settings / update_email_settings / add_email_domain / verify_email_domain / remove_email_domain /
// send_test_email / get_messaging_channels with the database and SES calls replaced: the same checks as the page
// (Conversations in the plan, admins only), partial updates, idempotent add, Verify through the service step.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
type Dom = { id: string; domain: string; status: string; replies?: unknown };
let domains: Dom[] = [];
const SUB = "33333333-2222-4333-8444-555555555555";
const overview = () => ({
  provider: "builtin_ses",
  sendingFrom: domains.some((d) => d.status === "verified") ? "hello@email.getpaid.in" : "gpc-1a2b3c@mail.asrmediapro.com",
  usingOwnDomain: domains.some((d) => d.status === "verified"),
  fromLocal: "hello",
  domains: domains.map((d) => ({ ...d, inUse: d.status === "verified", dnsRecords: [{ purpose: "DKIM", type: "CNAME", name: `k1._domainkey.${d.domain}`, value: "k1.dkim.amazonses.com", required: true }] })),
});
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    defaultSes: () => null,
    emailSendingOverview: async () => overview(),
    listSendingDomains: async () => domains,
    updateEmailSettings: async (_tx: unknown, sub: string, patch: Record<string, unknown>) => void calls.push(["update", sub, patch]),
    addSendingDomain: async (_tx: unknown, scope: { subAccountId: string }, raw: string, ses: unknown) => {
      const domain = real.normalizeDomain(raw);
      calls.push(["add", scope.subAccountId, domain, ses]);
      domains.push({ id: "d1", domain, status: "pending" });
      return { id: "d1", domain };
    },
    removeSendingDomain: async (_tx: unknown, sub: string, id: string) => {
      calls.push(["remove", sub, id]);
      domains = domains.filter((d) => d.id !== id);
    },
    verifySendingDomainNow: async (_as: unknown, service: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>, sub: string, id: string) => {
      await service(async () => calls.push(["verify", sub, id]));
      domains = domains.map((d) => (d.id === id ? { ...d, status: "verified" } : d));
      const o = overview();
      return { result: { status: "verified", mailFromStatus: "SUCCESS", error: null }, overview: o, domain: o.domains.find((d) => d.id === id) };
    },
    setSendingDomainReplies: async (_tx: unknown, owner: string, id: string, on: boolean) => {
      calls.push(["replies", owner, id, on]);
      domains = domains.map((d) => (d.id === id ? { ...d, replies: on ? { domain: `reply.${d.domain}`, status: "pending", dnsRecords: [{ type: "MX" }] } : null } : d));
      return { on, replyDomain: on ? `reply.${id}` : null };
    },
    sendTestEmail: async (_run: unknown, sub: string, to: string) => (calls.push(["test", sub, to]), { ok: true, from: '"GPC" <hello@email.getpaid.in>' }),
    messagingChannelsOverview: async () => ({ email: { provider: "builtin_ses", status: "connected" }, whatsapp: { status: "connected", phone: "+91 98765 43210" }, whatsappQr: [], mailbox: { status: "not_connected" }, chatWidget: { status: "not_connected" } }),
  };
});

const { emailSettingsTools } = await import("../src/lib/mcp/tools-email-settings");

function setup(level: string, modules = ["conversations"], features: Record<string, string> = {}) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => (calls.push(["service"]), fn({})),
    account: async () => ({ level, modules, features, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  emailSettingsTools(tool, ctx as never, { ses: () => ({ fake: true }) as never });
  return (name: string) => tools.get(name)!;
}

describe("MCP email settings tools", () => {
  beforeEach(() => {
    calls.length = 0;
    domains = [];
  });

  it("registers the tools", () => {
    const names: string[] = [];
    emailSettingsTools(((n: string) => void names.push(n)) as never, {} as never);
    expect(names).toEqual(["get_email_settings", "update_email_settings", "update_email_reply_settings", "add_email_domain", "verify_email_domain", "set_email_domain_replies", "remove_email_domain", "send_test_email", "get_messaging_channels"]);
  });

  it("adds a domain with its DNS records (once), verifies it through the service step and removes it", async () => {
    const t = setup("admin");
    const added = (await t("add_email_domain")({ domain: "https://Email.GetPaid.in/", from_local: "hello" })) as { created: boolean; domain: { domain: string; status: string; dnsRecords: unknown[] }; sendingFrom: string };
    expect(added).toMatchObject({ created: true, domain: { domain: "email.getpaid.in", status: "pending" }, sendingFrom: "gpc-1a2b3c@mail.asrmediapro.com" });
    expect(added.domain.dnsRecords).toHaveLength(1);
    expect(calls).toContainEqual(["add", SUB, "email.getpaid.in", { fake: true }]);
    expect(calls).toContainEqual(["update", SUB, { fromLocal: "hello" }]);
    // Again: the existing domain comes back, nothing is added.
    calls.length = 0;
    expect(await t("add_email_domain")({ domain: "email.getpaid.in" })).toMatchObject({ created: false, domain: { id: "d1" } });
    expect(calls.filter((c) => c[0] === "add")).toEqual([]);

    const v = await t("verify_email_domain")({ domain: "EMAIL.getpaid.in" });
    expect(v).toMatchObject({ id: "d1", status: "verified", inUse: true, problem: null, sendingFrom: "hello@email.getpaid.in", usingOwnDomain: true });
    expect(calls).toContainEqual(["service"]);
    expect(calls).toContainEqual(["verify", SUB, "d1"]);

    // Replies at reply.<domain>: on with its records, then off.
    expect(await t("set_email_domain_replies")({ domain: "email.getpaid.in", on: true })).toMatchObject({ domain: "email.getpaid.in", replies: { domain: "reply.email.getpaid.in", status: "pending" } });
    expect(await t("set_email_domain_replies")({ domain_id: "d1", on: false })).toEqual({ domain: "email.getpaid.in", replies: null });
    expect(calls.filter((c) => c[0] === "replies")).toEqual([
      ["replies", "account", "d1", true],
      ["replies", "account", "d1", false],
    ]);

    await expect(t("verify_email_domain")({})).rejects.toThrow("Pass domain_id or domain");
    await expect(t("verify_email_domain")({ domain: "other.in" })).rejects.toThrow("isn't added to this client account");
    expect(await t("remove_email_domain")({ domain_id: "d1" })).toMatchObject({ removed: "email.getpaid.in", sendingFrom: "gpc-1a2b3c@mail.asrmediapro.com" });
    expect(calls).toContainEqual(["remove", SUB, "d1"]);
  });

  it("updates only the fields passed", async () => {
    const t = setup("agency_owner");
    await t("update_email_settings")({ from_name: "Get Paid Clients", reply_to: null });
    expect(calls).toContainEqual(["update", SUB, { fromLocal: undefined, fromName: "Get Paid Clients", replyTo: null, physicalAddress: undefined, domainId: undefined, provider: undefined }]);
    await expect(t("update_email_settings")({})).rejects.toThrow("at least one setting");
  });

  it("reads settings and channels, and sends a test email only through the tool", async () => {
    const t = setup("admin");
    expect(await t("get_email_settings")({})).toMatchObject({ provider: "builtin_ses", usingOwnDomain: false });
    expect(await t("get_messaging_channels")({})).toMatchObject({ whatsapp: { status: "connected" } });
    expect(await t("send_test_email")({ to: " me@example.com " })).toEqual({ sent: true, from: '"GPC" <hello@email.getpaid.in>', to: "me@example.com" });
    expect(calls).toContainEqual(["test", SUB, " me@example.com "]);
  });

  it("needs Conversations in the plan and an admin, like the settings page", async () => {
    await expect(setup("user")("get_email_settings")({})).rejects.toThrow("Only admins can change email settings.");
    await expect(setup("user")("add_email_domain")({ domain: "x.in" })).rejects.toThrow("Only admins");
    await expect(setup("user")("set_email_domain_replies")({ domain: "x.in", on: true })).rejects.toThrow("Only admins");
    await expect(setup("admin", [])("get_messaging_channels")({})).rejects.toThrow("isn't turned on");
    await expect(setup("admin", ["conversations"], { conversations: "locked" })("update_email_settings")({ from_name: "x" })).rejects.toThrow("isn't included in this client account's plan");
    expect(calls.filter((c) => c[0] !== "service")).toEqual([]);
  });
});
