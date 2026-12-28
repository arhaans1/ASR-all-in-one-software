import { beforeEach, describe, expect, it, vi } from "vitest";

// The super admin panel as MCP tools, with the core functions replaced: super admin and platform owner checks, a
// new agency's owner, fields left out kept, and the agency desk's "ask ASR" ticket built from the client's ticket.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const AG2 = "22222222-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const calls: { name: string; args: unknown[] }[] = [];
let admin = true;
let owner = true;
let tax: Record<string, unknown> = {};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const rec = (name: string) => async (_tx: unknown, ...args: unknown[]) => void calls.push({ name, args });
  return {
    ...real,
    isPlatformAdmin: async () => admin,
    isPlatformOwner: async () => owner,
    isSupportStaff: async () => admin,
    isAgencyDesk: async (_tx: unknown, a: string) => a === AG,
    platformAgencyId: async () => AG2,
    listAllAgencies: async () => [
      { id: AG, name: "Acme", slug: "acme", plan: "starter", createdAt: new Date("2026-01-01"), subAccounts: 2, members: 3, deletedAt: null, branding: { logoUrl: "https://x.test/l.png", primaryColor: "#112233" }, billingPausedAt: null },
      { id: AG2, name: "ASR", slug: "asr", plan: "agency", createdAt: new Date("2026-01-01"), subAccounts: 1, members: 1, deletedAt: null, branding: {}, billingPausedAt: null },
    ],
    platformEmailUsage: async () => new Map([[AG, { sent: 5, bounced: 0, complained: 0 }], [AG2, { sent: 50, bounced: 1, complained: 0 }]]),
    ownerAgencySubAccounts: async () => [{ id: SUB, name: "Smile", kind: "client", createdAt: new Date(), visiting: false }],
    adminCreateAgency: async (_tx: unknown, i: unknown) => (calls.push({ name: "adminCreateAgency", args: [i] }), "new-agency"),
    inviteToAgency: async (_tx: unknown, s: unknown, i: unknown) => (calls.push({ name: "inviteToAgency", args: [s, i] }), { token: "tok" }),
    sendPlatformEmail: async (m: { to: string }) => (calls.push({ name: "sendPlatformEmail", args: [m.to] }), "id1"),
    activateAdded: async (p: Record<string, unknown>) => (calls.push({ name: "activateAdded", args: [p.token, p.email, p.name, p.platformEmail] }), { status: "active", phone: "taken", emailed: true }),
    setAgencyPlan: rec("setAgencyPlan"),
    updateAgency: rec("updateAgency"),
    archiveAgency: rec("archiveAgency"),
    restoreAgency: rec("restoreAgency"),
    ownerOpen: async (_tx: unknown, ...a: unknown[]) => (calls.push({ name: "ownerOpen", args: a }), "visit1"),
    ownerClose: rec("ownerClose"),
    getPlatformTaxProfile: async () => ({ gstin: null, legalName: null, address: null, hsnSac: null, gstRate: 18, invoicePrefix: "ASR", ...tax }),
    savePlatformTaxProfile: async (_tx: unknown, i: Record<string, unknown>) => {
      calls.push({ name: "savePlatformTaxProfile", args: [i] });
      tax = i;
    },
    findSupportThreadId: async (_tx: unknown, ref: string) => ref,
    getSupportThread: async (_tx: unknown, id: string) =>
      id === "missing"
        ? null
        : {
            thread: { id, number: 7, subject: "Can't publish", desk: id === "asr" ? "asr" : "agency", agencyId: AG, subAccountId: SUB, subAccountName: "Smile" },
            messages: [{ authorKind: "customer", body: "The publish button spins." }],
          },
    openSupportTicket: async (_tx: unknown, i: unknown) => (calls.push({ name: "openSupportTicket", args: [i] }), { id: "t2" }),
  };
});

const { platformAdminTools } = await import("../src/lib/mcp/tools-platform-admin");
const { supportTools } = await import("../src/lib/mcp/tools-support");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: U1, origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  platformAdminTools(tool, ctx as never);
  supportTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  admin = true;
  owner = true;
  tax = {};
});

describe("platform admin tools", () => {
  it("refuses people who aren't super admins, and owner-only tools for other admins", async () => {
    const t = setup();
    admin = false;
    await expect(t("set_agency_plan")({ agency_id: AG, plan: "starter" })).rejects.toThrow(/super admins/);
    expect(called("setAgencyPlan")).toHaveLength(0);
    admin = true;
    owner = false;
    await expect(t("open_agency_as_owner")({ agency_id: AG })).rejects.toThrow(/platform owner/);
    await expect(t("get_platform_revenue")({})).rejects.toThrow(/platform owner/);
    expect(called("ownerOpen")).toHaveLength(0);
  });

  it("creates an agency with its owner on it at once", async () => {
    const r = (await setup()("create_agency")({ name: "New Co", owner_email: " Boss@Example.test ", owner_phone: "+919845012345", owner_name: "Boss" })) as { owner: { status: string; whatsappSignIn: string }; message: string };
    expect(called("adminCreateAgency")[0]!.args[0]).toEqual({ name: "New Co", slug: undefined });
    expect(called("inviteToAgency")[0]!.args).toEqual([{ agencyId: "new-agency", userId: U1 }, { email: "boss@example.test", phone: "+919845012345", role: "owner" }]);
    expect(called("activateAdded")[0]!.args).toEqual(["tok", "boss@example.test", "Boss", true]);
    expect(r.owner).toMatchObject({ status: "active", whatsappSignIn: "taken" });
    expect(r.message).toContain("wasn't linked");
  });

  it("keeps an agency's branding when only the name changes, and rejects unknown agencies", async () => {
    const t = setup();
    await t("admin_update_agency")({ agency_id: AG, name: "Acme Ltd" });
    expect(called("updateAgency")[0]!.args).toEqual([AG, { name: "Acme Ltd", logoUrl: "https://x.test/l.png", primaryColor: "#112233" }]);
    await expect(t("delete_agency")({ agency_id: SUB, confirm_name: "x" })).rejects.toThrow(/No agency/);
    expect(called("archiveAgency")).toHaveLength(0);
  });

  it("shows one agency with its client accounts for the owner", async () => {
    const a = (await setup()("get_platform_agency")({ agency_id: AG })) as { emailsThisMonth: { sent: number }; clientAccounts: unknown[]; platformAgency: boolean };
    expect(a.emailsThisMonth.sent).toBe(5);
    expect(a.clientAccounts).toHaveLength(1);
    expect(a.platformAgency).toBe(false);
  });

  it("saves GST details, keeping fields left out", async () => {
    tax = { gstin: "29ABCDE1234F1Z5", legalName: "ASR Media", address: "Bengaluru" };
    await setup()("save_platform_gst")({ gst_rate: 12 });
    expect(called("savePlatformTaxProfile")[0]!.args[0]).toEqual({ gstin: "29ABCDE1234F1Z5", legalName: "ASR Media", address: "Bengaluru", hsnSac: "", gstRate: 12, invoicePrefix: "ASR" });
  });

  it("lists email use per agency, busiest first, with names", async () => {
    const r = (await setup()("get_platform_email_usage")({})) as { agencies: { agencyName: string }[]; total: number };
    expect(r.agencies.map((a) => a.agencyName)).toEqual(["ASR", "Acme"]);
    expect(r.total).toBe(55);
  });

  it("opens an owner visit for one client account", async () => {
    const r = (await setup()("open_agency_as_owner")({ agency_id: AG, sub_account_id: SUB, reason: "Check publish" })) as { visitId: string; url: string };
    expect(called("ownerOpen")[0]!.args).toEqual([AG, SUB, "Check publish"]);
    expect(r).toMatchObject({ visitId: "visit1", url: `https://crm.example.test/s/${SUB}` });
  });
});

describe("ask_asr_about_client_ticket", () => {
  it("opens a ticket on ASR's desk about the client account, quoting the client's ticket", async () => {
    const r = (await setup()("ask_asr_about_client_ticket")({ ticket: "c1", question: "Is publishing down?" })) as { id: string };
    expect(r.id).toBe("t2");
    const opened = called("openSupportTicket")[0]!.args[0] as { agencyId: string; subAccountId: string; subject: string; body: string };
    expect(opened).toMatchObject({ agencyId: AG, subAccountId: SUB, subject: "Client ticket #7: Can't publish" });
    expect(opened.body).toContain("Is publishing down?");
    expect(opened.body).toContain("The publish button spins.");
  });

  it("only works on a client's ticket on the agency's desk", async () => {
    await expect(setup()("ask_asr_about_client_ticket")({ ticket: "asr", question: "?" })).rejects.toThrow(/client's ticket/);
    expect(called("openSupportTicket")).toHaveLength(0);
  });
});
