import { beforeEach, describe, expect, it, vi } from "vitest";

// Agency email sending as tools (domains, sign-in emails status, test send) with the database and SES replaced:
// agency owners only, idempotent add, Verify through the service step, the test email to the person's own address.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
type Dom = { id: string; domain: string; status: string; isDefault: boolean; lastError: null; verifiedAt: null; records: unknown[]; reply?: unknown };
let domains: Dom[] = [];
let role: "owner" | "staff" | null = "owner";
const AG = "44444444-2222-4333-8444-555555555555";
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async () => (role ? { agency: { id: AG, name: "Get Paid", slug: "gp", branding: {} }, role, permissions: role === "owner" ? ["white_label.manage"] : [] } : null),
    listAgencySendingDomains: async () => domains,
    addAgencySendingDomain: async (_tx: unknown, scope: { agencyId: string }, raw: string) => {
      const domain = real.normalizeDomain(raw);
      calls.push(["add", scope.agencyId, domain]);
      domains.push({ id: "d1", domain, status: "pending", isDefault: false, lastError: null, verifiedAt: null, records: [{ type: "CNAME" }] });
      return { id: "d1", domain };
    },
    verifyAgencySendingDomainNow: async (_as: unknown, service: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>, agencyId: string, id: string) => {
      await service(async () => calls.push(["check", agencyId, id]));
      domains = domains.map((d) => (d.id === id ? { ...d, status: "verified" } : d));
      return { result: { status: "verified", mailFromStatus: "SUCCESS", error: null }, reply: null, domain: domains.find((d) => d.id === id) };
    },
    setSendingDomainReplies: async (_tx: unknown, owner: string, id: string, on: boolean) => {
      calls.push(["replies", owner, id, on]);
      domains = domains.map((d) => (d.id === id ? { ...d, reply: on ? { domain: `reply.${d.domain}`, status: "pending", dnsRecords: [{ type: "MX" }] } : null } : d));
      return { on, replyDomain: on ? "reply.x" : null };
    },
    setAgencyDefaultSendingDomain: async (_tx: unknown, agencyId: string, id: string | null) => {
      calls.push(["default", agencyId, id]);
      domains = domains.map((d) => ({ ...d, isDefault: d.id === id }));
    },
    removeAgencySendingDomain: async (_tx: unknown, agencyId: string, id: string) => {
      calls.push(["remove", agencyId, id]);
      domains = domains.filter((d) => d.id !== id);
    },
    // app.auth_email_brand for the agency (withService): its name, logo and colour, as real sign-in delivery uses.
    authEmailBrand: async (_tx: unknown, who: { agencyId?: string }) => (calls.push(["brand", who.agencyId]), { name: "Get Paid", logoUrl: "https://cdn.example.test/gp.png", primaryColor: "#333333" }),
    authEmailStatus: async () => {
      const d = domains.find((x) => x.isDefault && x.status === "verified")?.domain ?? null;
      return { hookOn: true, branded: !!d, brand: { name: "Get Paid", logoUrl: null, primaryColor: null }, sendingDomain: d, from: d ? `"Get Paid" <noreply@${d}>` : null, sesReady: true, platformEmailReady: true };
    },
  };
});

const { agencyEmailTools } = await import("../src/lib/mcp/tools-agency-email");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const sesSent: { from: string; to: string; subject: string; html?: string }[] = [];
  const platformSent: { to: string; subject: string; html?: string; fromName?: string }[] = [];
  const ses = { send: async (m: { from: string; to: string; subject: string }) => (sesSent.push(m), { messageId: "ses-1" }) };
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ execute: async () => [{ email: "owner@example.com" }] }),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => (calls.push(["service"]), fn({})),
  };
  agencyEmailTools(tool, ctx as never, { ses: () => ses as never, sendPlatform: async (m: (typeof platformSent)[number]) => (platformSent.push(m), "re-1") });
  return { t: (name: string) => tools.get(name)!, sesSent, platformSent };
}

describe("MCP agency email tools", () => {
  beforeEach(() => {
    calls.length = 0;
    domains = [];
    role = "owner";
  });

  it("registers the tools", () => {
    const names: string[] = [];
    agencyEmailTools(((n: string) => void names.push(n)) as never, {} as never);
    expect(names).toEqual(["get_agency_email_settings", "add_agency_email_domain", "verify_agency_email_domain", "set_agency_default_email_domain", "set_agency_email_domain_replies", "remove_agency_email_domain", "send_test_sign_in_email"]);
  });

  it("adds (once), verifies through the service step, makes it the default and brands sign-in emails, then removes it", async () => {
    const { t } = setup();
    expect(await t("add_agency_email_domain")({ agency_id: AG, domain: "https://Mail.GetPaid.in/" })).toMatchObject({ created: true, domain: { domain: "mail.getpaid.in", status: "pending" } });
    expect(await t("add_agency_email_domain")({ agency_id: AG, domain: "mail.getpaid.in" })).toMatchObject({ created: false });
    expect(calls.filter((c) => c[0] === "add")).toHaveLength(1);
    const v = (await t("verify_agency_email_domain")({ agency_id: AG, domain: "mail.getpaid.in" })) as { domain: { status: string } };
    expect(v.domain.status).toBe("verified");
    expect(calls).toContainEqual(["service"]);
    expect(calls).toContainEqual(["check", AG, "d1"]);
    // Replies at reply.<domain>: on with its records, then off.
    expect(await t("set_agency_email_domain_replies")({ agency_id: AG, domain: "mail.getpaid.in", on: true })).toMatchObject({ domain: "mail.getpaid.in", replies: { domain: "reply.mail.getpaid.in", status: "pending" } });
    expect(await t("set_agency_email_domain_replies")({ agency_id: AG, domain_id: "d1", on: false })).toEqual({ domain: "mail.getpaid.in", replies: null });
    expect(calls.filter((c) => c[0] === "replies")).toEqual([
      ["replies", "agency", "d1", true],
      ["replies", "agency", "d1", false],
    ]);
    const s = (await t("set_agency_default_email_domain")({ agency_id: AG, domain_id: "d1" })) as { signInEmails: { branded: boolean; from: string } };
    expect(s.signInEmails).toMatchObject({ branded: true, from: '"Get Paid" <noreply@mail.getpaid.in>' });
    await t("set_agency_default_email_domain")({ agency_id: AG });
    expect(calls).toContainEqual(["default", AG, null]);
    expect(await t("remove_agency_email_domain")({ agency_id: AG, domain_id: "d1" })).toMatchObject({ removed: "mail.getpaid.in", domains: [] });
  });

  it("test sign-in email: to the person's own address, from the agency's domain", async () => {
    domains = [{ id: "d1", domain: "mail.getpaid.in", status: "verified", isDefault: true, lastError: null, verifiedAt: null, records: [] }];
    const { t, sesSent } = setup();
    expect(await t("send_test_sign_in_email")({ agency_id: AG, kind: "magiclink" })).toMatchObject({ sent: true, to: "owner@example.com", via: "ses", from: '"Get Paid" <noreply@mail.getpaid.in>' });
    expect(sesSent[0]).toMatchObject({ to: "owner@example.com", subject: "[Test] Your sign-in link for Get Paid" });
  });

  it("test sign-in email without white label: the agency's logo and colour (as members get them) from the platform's address", async () => {
    const { t, sesSent, platformSent } = setup();
    expect(await t("send_test_sign_in_email")({ agency_id: AG, kind: "magiclink" })).toMatchObject({ sent: true, to: "owner@example.com", via: "resend", branded: true, look: "Get Paid", ownDomain: false });
    // The brand comes from the same lookup as real delivery (app.auth_email_brand, through the service step).
    expect(calls).toEqual([["service"], ["brand", AG]]);
    expect(sesSent).toEqual([]);
    expect(platformSent[0]).toMatchObject({ to: "owner@example.com", subject: "[Test] Your sign-in link for Get Paid", fromName: "Get Paid" });
    expect(platformSent[0]!.html).toContain("https://cdn.example.test/gp.png");
    expect(platformSent[0]!.html?.toLowerCase()).toContain("#333333");
    expect(platformSent[0]!.html).not.toContain("#1a1a1a");
    expect(platformSent[0]!.html).toContain("https://crm.example.test/auth/confirm");
  });

  it("agency staff and outsiders can't use them", async () => {
    const { t } = setup();
    role = "staff";
    await expect(t("get_agency_email_settings")({ agency_id: AG })).rejects.toThrow(/agency owner/);
    await expect(t("set_agency_email_domain_replies")({ agency_id: AG, domain_id: "d1", on: true })).rejects.toThrow(/agency owner/);
    role = null;
    await expect(t("send_test_sign_in_email")({ agency_id: AG, kind: "magiclink" })).rejects.toThrow(/agency owner/);
    expect(calls).toEqual([]);
  });
});
