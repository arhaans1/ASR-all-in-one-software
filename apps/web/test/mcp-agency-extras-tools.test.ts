import { beforeEach, describe, expect, it, vi } from "vitest";

// The agency tools added for the Agency pages (AI settings, selling client accounts, Plan & usage, app domain, mailbox
// checker, roles, staff access, invitations, Meta ad accounts, client support), with the core functions replaced:
// each calls the same function as the app's action, with the page's own checks.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "22222222-2222-4333-8444-555555555555";
const OWN = "33333333-2222-4333-8444-555555555555";
const ROLE = "44444444-2222-4333-8444-555555555555";
const SYS = "55555555-2222-4333-8444-555555555555";
const AROLE = "66666666-2222-4333-8444-555555555555";
const INV = "77777777-2222-4333-8444-555555555555";
const SKILL = "88888888-2222-4333-8444-555555555555";
const T = "99999999-2222-4333-8444-555555555555";
const OTHER = "aaaaaaaa-2222-4333-8444-555555555555";

const calls: unknown[][] = [];
let access: { role: string; permissions: string[]; agency: { id: string; name: string; slug: string; branding: Record<string, unknown> } } | null = null;
const roles = [
  { id: SYS, name: "Admin", level: "sub_account", isSystem: true, dataScope: "all", pushDefault: false, members: 3, permissions: ["contacts.view"], edited: true, defaultPermissions: ["contacts.view", "contacts.edit"], newDefaults: ["contacts.export"] },
  { id: ROLE, name: "Closer", level: "sub_account", isSystem: false, dataScope: null, pushDefault: false, members: 2, permissions: ["contacts.view", "contacts.edit"], edited: false, defaultPermissions: null, newDefaults: [] },
  { id: AROLE, name: "Account manager", level: "agency", isSystem: false, dataScope: null, pushDefault: false, members: 0, permissions: [], edited: false, defaultPermissions: null, newDefaults: [] },
];

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const rec = (name: string) => async (_tx: unknown, ...args: unknown[]) => void calls.push([name, ...args]);
  return {
    ...real,
    activateAdded: async (p: Record<string, unknown>) => (calls.push(["added", { token: p.token, email: p.email, name: p.name, origin: p.origin }]), { status: "active", phone: "linked", emailed: true }),
    getAgencyAccess: async () => access,
    listSubAccounts: async () => [
      { id: SUB, name: "Smile Dental", kind: "client", agencyAi: true, billingPausedAt: new Date("2026-01-01T00:00:00Z"), billingPauseReason: "manual", billingSubscriptionId: null },
      { id: OWN, name: "Our workspace", kind: "internal", agencyAi: false, billingPausedAt: null, billingPauseReason: null, billingSubscriptionId: null },
    ],
    listAgencyAiKeys: async () => [{ provider: "anthropic", keyHint: "ab12", model: null, updatedAt: new Date() }],
    getRouting: async () => ({ copy: { provider: "anthropic", model: "m", custom: false } }),
    listPrices: async () => [],
    getSpend: async (_tx: unknown, scope: unknown, month: unknown) => (calls.push(["spend", scope, month]), { total: 5, bySubAccount: [{ sub_account_id: SUB, cost: 5 }] }),
    listBudgets: async () => new Map([[SUB, 20]]),
    setAgencyAiModel: rec("model"),
    removeAgencyAiKey: rec("removeKey"),
    setRouting: rec("routing"),
    setPrice: rec("price"),
    setBudget: rec("budget"),
    setSubAccountAgencyAi: rec("agencyAi"),
    listSkills: async () => [{ id: SKILL, slug: "s", title: "S", kind: "copy", version: 1, agency_id: null, created_at: "2026-01-01", references: 0, overridden: false }],
    getSkill: async () => ({ systemPrompt: "You write copy." }),
    editSkillPrompt: async (_tx: unknown, ...args: unknown[]) => (calls.push(["skill", ...args]), "new-id"),
    saasOverview: async () => ({ workspaces: [], products: [], graceDays: 3 }),
    setClientGraceDays: rec("grace"),
    setClientPaused: rec("paused"),
    saasPlanOptions: async (_tx: unknown, id: string) => (calls.push(["planOptions", id]), { kind: "client", planName: "Starter", pausedAt: null, pauseReason: null, subscription: null, products: [{ productId: "p-growth", name: "Growth", planName: "Growth", price: "₹7,000.00 / month", amount: 700000, currency: "INR", billing: "subscription" }] }),
    saasPlanPaymentLink: async (_tx: unknown, id: string, product: string, origin: string) => (calls.push(["planLink", id, product]), `${origin}/pay/${product}?for=signed`),
    emailUsageByAccount: async () => [{ subAccountId: SUB, name: "Smile Dental", sent: 9, delivered: 9, bounced: 0, complained: 0, opened: 1, clicked: 0, pausedAt: null, pauseReason: null, monthlyCap: 100 }],
    setEmailMonthlyCap: rec("cap"),
    resumeEmailSending: rec("resume"),
    getAgencySubscription: async () => ({ plan: "starter", status: "active", currentPeriodEnd: null, pendingPlan: null, trialEndsAt: null, payUrl: null }),
    getAgencyBillingProfile: async () => ({ legalName: "Acme", gstin: null, stateCode: "29", address: null }),
    listAgencyInvoices: async () => [],
    saveAgencyBillingProfile: rec("billing"),
    changeAgencyPlan: async (_tx: unknown, service: unknown, ...args: unknown[]) => (calls.push(["plan", typeof service, ...args]), "now"),
    cancelAgencySubscription: rec("cancel"),
    setAgencyAppDomain: async (_tx: unknown, _a: string, h: string) => (calls.push(["setDomain", h]), h),
    setAgencyAppDomainStatus: rec("domainStatus"),
    removeAgencyAppDomain: async () => (calls.push(["removeDomain"]), "app.old.test"),
    addDomainToVercel: async (h: string) => (calls.push(["vercelAdd", h]), { status: "pending", detail: null, records: [] }),
    removeDomainFromVercel: async (h: string) => void calls.push(["vercelRemove", h]),
    checkDomainOnVercel: async () => null,
    saveMailboxChecker: rec("mailbox"),
    getMailboxChecker: async () => ({ provider: "zerobounce", keyHint: "1234", enabled: true, updatedAt: new Date() }),
    savePhoneChecker: rec("phone"),
    getPhoneChecker: async () => ({ provider: "twilio", sidHint: "cdef", tokenHint: "3210", enabled: true, blockNonFixedVoip: true, blockFixedVoip: false, blockLandline: true, updatedAt: new Date() }),
    saveAiLeadCheckAccounts: rec("aiLeadCheckAccounts"),
    getAiLeadCheckAccounts: async () => ({ agencyEnabled: true, scope: "selected", accounts: [{ id: OWN, name: "Our workspace", kind: "internal", ai: true }, { id: SUB, name: "Smile Dental", kind: "client", ai: false }] }),
    saveLeadCheckAccounts: rec("leadCheckAccounts"),
    getLeadCheckAccounts: async () => ({
      email: { enabled: true, scope: "selected" },
      phone: { enabled: false, scope: "all" },
      accounts: [{ id: OWN, name: "Our workspace", kind: "internal", email: true, phone: true }, { id: SUB, name: "Smile Dental", kind: "client", email: false, phone: false }],
    }),
    testPhoneChecker: async (_as: unknown, _service: unknown, ...args: unknown[]) => (calls.push(["phoneTest", ...args]), { accepted: true }),
    listRoles: async () => roles,
    createRole: async (_tx: unknown, ...args: unknown[]) => (calls.push(["createRole", ...args]), "r-new"),
    renameRole: rec("rename"),
    setRolePermission: rec("perm"),
    deleteRole: rec("deleteRole"),
    saveSystemRole: async (_tx: unknown, ...args: unknown[]) => (calls.push(["saveSystem", ...args]), 3),
    resetSystemRole: async (_tx: unknown, ...args: unknown[]) => (calls.push(["resetSystem", ...args]), 3),
    setRoleDefault: async (_tx: unknown, ...args: unknown[]) => (calls.push(["default", ...args]), { created: 2, updated: 0 }),
    listAgencyStaffAccess: async () => [{ userId: OTHER, name: "Priya", agencyWide: null, assigned: [] }],
    assignStaff: rec("assign"),
    setAgencyWide: rec("wide"),
    inviteToAgency: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["invite", input]), { token: "tok" }),
    sendPlatformEmail: async () => "sent",
    listPendingInvitations: async () => [{ id: INV, email: "a@b.test", agencyRole: "staff", createdAt: new Date(), expiresAt: new Date(), expired: false }],
    invitationForResend: async () => ({ email: "a@b.test", teamName: "Acme", agency: { name: "Acme", branding: {} } }),
    renewInvitation: async () => "tok2",
    revokeInvitation: rec("revoke"),
    agencyMetaClient: async () => ({ ns: "x" }),
    listAdAccounts: async () => [{ id: "act_1", name: "Ads" }],
    linkVisibleMetaAdAccount: async (_tx: unknown, scope: unknown, input: unknown) => (calls.push(["link", scope, input]), "row1"),
    listMetaAdAccounts: async () => [{ id: "row1", adAccountId: "act_1" }],
    removeMetaAdAccount: rec("unlink"),
    removeMetaConnection: rec("disconnect"),
    removeClientMetaToken: rec("disconnect-client"),
    getAgencySupportSettings: async () => ({ clientSupport: "agency", supportEmail: "help@acme.test", clientChat: false }),
    listClientChatAccounts: async () => [],
    saveAgencySupportSettings: rec("support"),
    setClientChatAccounts: rec("chatAccounts"),
    getSupportThread: async (_tx: unknown, id: string) =>
      id === T
        ? { thread: { desk: "agency", agencyId: AG, subAccountId: SUB, subAccountName: "Smile Dental", number: 7, subject: "Login" }, messages: [{ authorKind: "customer", body: "Can't log in" }] }
        : { thread: { desk: "asr", agencyId: AG }, messages: [] },
    openSupportTicket: async (_tx: unknown, input: unknown) => (calls.push(["ticket", input]), { id: "t-new", number: 8 }),
  };
});

const { agencyExtraTools } = await import("../src/lib/mcp/tools-agency-extras");

function setup(role: "owner" | "staff" | "platform_admin" | null = "owner", permissions: string[] = ["ai_settings.manage", "ai_skills.manage"], branding: Record<string, unknown> = {}) {
  access = role ? { role, permissions, agency: { id: AG, name: "Acme", slug: "acme", branding } } : null;
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "me",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => {
      throw new Error("not used");
    },
  };
  agencyExtraTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP agency extra tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("refuses people who aren't in the agency", async () => {
    await expect(setup(null)("list_agency_roles")({ agency_id: AG })).rejects.toThrow(/not a member/);
  });

  it("shows AI settings without key details, to people with the AI settings permission", async () => {
    const out = (await setup()("get_agency_ai_settings")({ agency_id: AG })) as { keys: unknown[]; accounts: unknown[] };
    expect(out.keys).toEqual([{ provider: "anthropic", model: null }]);
    expect(JSON.stringify(out)).not.toContain("ab12");
    expect(out.accounts[0]).toMatchObject({ id: SUB, usesAgencyAi: true, monthlyCapUsd: 20, spendThisMonthUsd: 5 });
    await expect(setup("staff", [])("get_agency_ai_settings")({ agency_id: AG })).rejects.toThrow(/AI settings permission/);
  });

  it("changes AI routing, prices, caps and agency AI per client account", async () => {
    const t = setup();
    await t("set_ai_routing")({ agency_id: AG, job_type: "copy", provider: "openai", model: "gpt-x" });
    await t("set_ai_price")({ agency_id: AG, provider: "openai", model: "gpt-x", input_per_mtok: 1, output_per_mtok: 2, cache_read_per_mtok: 0, cache_write_per_mtok: 0, per_image: {}, batch_multiplier: 0.5 });
    await t("set_ai_budget")({ agency_id: AG, sub_account_id: SUB, monthly_cap_usd: null });
    await t("set_client_agency_ai")({ agency_id: AG, sub_account_id: SUB, on: false });
    await t("set_ai_key_model")({ agency_id: AG, provider: "anthropic", model: null });
    await t("remove_ai_key")({ agency_id: AG, provider: "xai" });
    expect(calls).toEqual([
      ["routing", AG, "copy", "openai", "gpt-x"],
      ["price", AG, { provider: "openai", model: "gpt-x", inputPerMtok: 1, outputPerMtok: 2, cacheReadPerMtok: 0, cacheWritePerMtok: 0, perImage: {}, batchMultiplier: 0.5 }],
      ["budget", SUB, null],
      ["agencyAi", SUB, false],
      ["model", AG, "anthropic", null],
      ["removeKey", AG, "xai"],
    ]);
    await expect(t("set_ai_budget")({ agency_id: AG, sub_account_id: OTHER, monthly_cap_usd: 5 })).rejects.toThrow(/isn't in this agency/);
  });

  it("reads and saves AI skills for the agency", async () => {
    const t = setup();
    expect(await t("get_ai_skill")({ agency_id: AG, skill_id: SKILL })).toMatchObject({ systemPrompt: "You write copy." });
    expect(await t("update_ai_skill")({ agency_id: AG, skill_id: SKILL, system_prompt: "x".repeat(30) })).toEqual({ id: "new-id" });
    expect(calls.at(-1)).toEqual(["skill", AG, SKILL, "x".repeat(30)]);
    await expect(t("update_ai_skill")({ agency_id: AG, skill_id: OTHER, system_prompt: "x".repeat(30) })).rejects.toThrow(/No skill/);
    await expect(setup("staff", [])("list_ai_skills")({ agency_id: AG })).rejects.toThrow(/AI skills permission/);
    await t("get_ai_spend")({ agency_id: AG, month: "2026-11" });
    expect(calls.at(-1)).toEqual(["spend", { agencyId: AG }, "2026-11"]);
  });

  it("lists client billing, sets grace days and pauses only client accounts", async () => {
    const t = setup();
    const out = (await t("list_client_billing")({ agency_id: AG })) as { graceDays: number; clients: unknown[] };
    expect(out.graceDays).toBe(3);
    expect(out.clients).toEqual([{ id: SUB, name: "Smile Dental", paused: true, reason: "manual", pausesAt: null, paidByPlanSubscription: false }]);
    await t("set_client_grace_days")({ agency_id: AG, days: 7 });
    await t("set_client_paused")({ agency_id: AG, sub_account_id: SUB, paused: false });
    expect(calls).toEqual([["grace", AG, 7], ["paused", SUB, false]]);
    await expect(t("set_client_paused")({ agency_id: AG, sub_account_id: OWN, paused: true })).rejects.toThrow(/Only client accounts/);
  });

  it("gives a client plan payment link tied to an existing client account", async () => {
    const t = setup();
    expect(await t("get_client_plan_payment_link")({ agency_id: AG, sub_account_id: SUB })).toEqual({
      planName: "Starter",
      subscription: null,
      products: [{ id: "p-growth", name: "Growth", plan: "Growth", price: "₹7,000.00 / month" }],
    });
    const PRODUCT = "11111111-2222-4333-8444-555555555555";
    const out = (await t("get_client_plan_payment_link")({ agency_id: AG, sub_account_id: SUB, product_id: PRODUCT })) as { url: string };
    expect(out.url).toMatch(new RegExp(`/pay/${PRODUCT}\\?for=signed$`));
    expect(calls).toEqual([["planOptions", SUB], ["planLink", SUB, PRODUCT]]);
    await expect(t("get_client_plan_payment_link")({ agency_id: AG, sub_account_id: OWN })).rejects.toThrow(/Only client accounts/);
    await expect(t("get_client_plan_payment_link")({ agency_id: AG, sub_account_id: OTHER })).rejects.toThrow(/isn't in this agency/);
  });

  it("sets email limits and resumes sending per client account", async () => {
    const t = setup();
    expect(((await t("list_client_email_usage")({ agency_id: AG })) as { accounts: unknown[] }).accounts[0]).toMatchObject({ id: SUB, sent: 9, monthlyLimit: 100, sendingPaused: null });
    await t("set_client_email_limit")({ agency_id: AG, sub_account_id: SUB, monthly_limit: 500 });
    await t("resume_client_email")({ agency_id: AG, sub_account_id: SUB });
    expect(calls).toEqual([["cap", SUB, 500], ["resume", SUB]]);
  });

  it("keeps the agency's billing to owners, and changes the plan through the trusted step", async () => {
    await expect(setup("staff")("get_agency_billing")({ agency_id: AG })).rejects.toThrow(/Only agency owners/);
    await expect(setup("staff")("cancel_agency_plan")({ agency_id: AG })).rejects.toThrow(/Only agency owners/);
    const t = setup();
    expect(await t("change_agency_plan")({ agency_id: AG, plan: "pro" })).toEqual({ plan: "pro", applies: "now" });
    await t("cancel_agency_plan")({ agency_id: AG });
    await t("save_agency_billing_details")({ agency_id: AG, legal_name: "Acme", gstin: null, state_code: "29", address: null });
    expect(calls.slice(0, 3)).toEqual([["plan", "function", AG, "pro"], ["cancel", AG], ["billing", AG, { legalName: "Acme", gstin: "", stateCode: "29", address: "" }]]);
  });

  it("sets the app domain for owners, swapping the old one on the host", async () => {
    await expect(setup("staff")("set_app_domain")({ agency_id: AG, hostname: "app.acme.test" })).rejects.toThrow(/Only agency owners/);
    const t = setup("owner", [], { appDomain: "app.old.test" });
    await t("set_app_domain")({ agency_id: AG, hostname: "app.acme.test" });
    expect(calls).toEqual([["setDomain", "app.acme.test"], ["vercelRemove", "app.old.test"], ["vercelAdd", "app.acme.test"], ["domainStatus", AG, "app.acme.test", { status: "pending", detail: null, records: [] }]]);
    calls.length = 0;
    expect(await t("remove_app_domain")({ agency_id: AG })).toEqual({ ok: true, removed: "app.old.test" });
    expect(calls).toEqual([["removeDomain"], ["vercelRemove", "app.old.test"]]);
  });

  it("switches the mailbox checker without ever taking or showing the key", async () => {
    const out = await setup()("set_mailbox_checker")({ agency_id: AG, provider: "neverbounce", enabled: false });
    expect(calls).toEqual([["mailbox", AG, { provider: "neverbounce", enabled: false }]]);
    expect(out).toEqual({ checker: { provider: "zerobounce", keySaved: true, enabled: true } });
  });

  it("shows and chooses which subaccounts use the paid checks, for agency owners and admins only", async () => {
    const t = setup("owner", ["team.manage"]);
    const accounts = [
      { sub_account_id: OWN, name: "Our workspace", kind: "internal", selected: { email: true, phone: true }, runs: { email: true, phone: false } },
      { sub_account_id: SUB, name: "Smile Dental", kind: "client", selected: { email: false, phone: false }, runs: { email: false, phone: false } },
    ];
    expect(await t("get_lead_check_accounts")({ agency_id: AG })).toMatchObject({ email: { enabled: true, scope: "selected" }, phone: { enabled: false, scope: "all" }, accounts });
    expect(await t("set_lead_check_accounts")({ agency_id: AG, phone_scope: "selected", accounts: [{ sub_account_id: SUB, email: true }] })).toMatchObject({ accounts });
    expect(calls).toContainEqual(["leadCheckAccounts", AG, { emailScope: undefined, phoneScope: "selected", accounts: [{ id: SUB, email: true }] }]);
    calls.length = 0;
    for (const name of ["get_lead_check_accounts", "set_lead_check_accounts"]) await expect(setup("staff", [])(name)({ agency_id: AG })).rejects.toThrow("Only agency owners and admins");
    expect(calls).toEqual([]);
  });

  it("shows and chooses which subaccounts use the AI answer check, for agency owners and admins only", async () => {
    const t = setup("owner", ["team.manage"]);
    expect(await t("get_ai_lead_check_accounts")({ agency_id: AG })).toMatchObject({ agency_enabled: true, scope: "selected", accounts: [{ sub_account_id: OWN, runs: true }, { sub_account_id: SUB, selected: false, runs: false }] });
    await t("set_ai_lead_check_accounts")({ agency_id: AG, accounts: [{ sub_account_id: SUB, on: true }] });
    expect(calls).toContainEqual(["aiLeadCheckAccounts", AG, { scope: undefined, accounts: [{ id: SUB, ai: true }] }]);
    expect(await setup("staff", ["ai_settings.manage"])("get_ai_lead_check_accounts")({ agency_id: AG })).toMatchObject({ agency_enabled: true });
    for (const name of ["get_ai_lead_check_accounts", "set_ai_lead_check_accounts"]) await expect(setup("staff", [])(name)({ agency_id: AG })).rejects.toThrow("people with the AI settings permission");
  });

  it("switches the phone checker keeping the rules left out, without ever taking or showing the Twilio account", async () => {
    const t = setup();
    const out = await t("set_phone_checker")({ agency_id: AG, enabled: true, block_fixed_voip: true });
    expect(calls).toEqual([["phone", AG, { enabled: true, blockNonFixedVoip: true, blockFixedVoip: true, blockLandline: true }]]);
    expect(out).toEqual({ checker: { provider: "twilio", accountSaved: true, enabled: true, blockNonFixedVoip: true, blockFixedVoip: false, blockLandline: true } });
    expect(JSON.stringify(await t("get_phone_checker")({ agency_id: AG }))).not.toMatch(/cdef|3210/);
    expect(await t("test_phone_checker")({ agency_id: AG, phone: "98111 22233" })).toEqual({ accepted: true });
    expect(calls.at(-1)).toEqual(["phoneTest", AG, "98111 22233"]);
    await expect(setup(null)("test_phone_checker")({ agency_id: AG, phone: "98111 22233" })).rejects.toThrow(/not a member/);
  });

  it("edits only custom agency roles, with the same rules as the Roles page", async () => {
    const t = setup();
    await expect(t("update_agency_role")({ agency_id: AG, role_id: SYS, name: "X" })).rejects.toThrow(/System roles/);
    await t("update_agency_role")({ agency_id: AG, role_id: ROLE, name: "Sales closer", permissions: ["contacts.view", "opportunities.view"] });
    expect(calls).toEqual([["rename", ROLE, "Sales closer"], ["perm", ROLE, "opportunities.view", true], ["perm", ROLE, "contacts.edit", false]]);
    await expect(t("delete_agency_role")({ agency_id: AG, role_id: ROLE })).rejects.toThrow(/pass replacement_role_id/);
    await expect(t("delete_agency_role")({ agency_id: AG, role_id: ROLE, replacement_role_id: AROLE })).rejects.toThrow(/same level/);
    await t("delete_agency_role")({ agency_id: AG, role_id: ROLE, replacement_role_id: SYS });
    expect(calls.at(-1)).toEqual(["deleteRole", ROLE, SYS]);
    await expect(t("set_agency_role_default")({ agency_id: AG, role_id: AROLE, on: true, overwrite: false })).rejects.toThrow(/Only client-account roles/);
    expect(await t("set_agency_role_default")({ agency_id: AG, role_id: ROLE, on: true, overwrite: false })).toEqual({ created: 2, updated: 0 });
    expect(await t("create_agency_role")({ agency_id: AG, name: "Copy", clone_from: SYS })).toEqual({ id: "r-new" });
  });

  it("edits a system role for this agency only, shows what's new and resets it to default", async () => {
    const t = setup();
    const listed = (await t("list_agency_roles")({ agency_id: AG })) as { roles: Record<string, unknown>[] };
    expect(listed.roles[0]).toMatchObject({ id: SYS, system: true, edited: true, defaultPermissions: ["contacts.view", "contacts.edit"], newDefaults: ["contacts.export"] });
    expect(listed.roles[1]).not.toHaveProperty("edited");
    await t("update_agency_role")({ agency_id: AG, role_id: SYS, permissions: ["contacts.view", "contacts.export"] });
    expect(calls).toEqual([["saveSystem", AG, SYS, { permissions: ["contacts.view", "contacts.export"], dismissNew: false }]]);
    calls.length = 0;
    await t("update_agency_role")({ agency_id: AG, role_id: SYS, dismiss_new: true });
    expect(calls).toEqual([["saveSystem", AG, SYS, { permissions: ["contacts.view"], dismissNew: true }]]);
    calls.length = 0;
    await t("reset_agency_role")({ agency_id: AG, role_id: SYS });
    expect(calls).toEqual([["resetSystem", AG, SYS]]);
    await expect(t("reset_agency_role")({ agency_id: AG, role_id: ROLE })).rejects.toThrow(/Only system roles/);
  });

  it("sets staff access, never your own, and only for the agency's client accounts", async () => {
    const t = setup();
    await expect(t("set_staff_access")({ agency_id: AG, user_id: "me", agency_wide_role_id: null })).rejects.toThrow(/your own access/);
    await expect(t("set_staff_access")({ agency_id: AG, user_id: OTHER, assigned: [{ sub_account_id: OTHER, role_id: null }] })).rejects.toThrow(/isn't in this agency/);
    await t("set_staff_access")({ agency_id: AG, user_id: OTHER, assigned: [{ sub_account_id: SUB, role_id: ROLE }] });
    expect(calls).toEqual([["assign", AG, OTHER, SUB, ROLE]]);
    await t("set_staff_access")({ agency_id: AG, user_id: OTHER, agency_wide_role_id: AROLE });
    expect(calls.at(-1)).toEqual(["wide", AG, OTHER, AROLE]);
  });

  it("adds people to the agency at once (owners), and resends or revokes its invitations", async () => {
    await expect(setup("staff")("invite_agency_member")({ agency_id: AG, email: "x@y.test", phone: "+919845012345", role: "staff" })).rejects.toThrow(/Only agency owners/);
    const t = setup("owner", [], { appDomain: "app.acme.test", appDomainStatus: "active" });
    expect(await t("invite_agency_member")({ agency_id: AG, email: "x@y.test", phone: "+919845012345", name: "Xena", role: "owner" })).toMatchObject({ added: "x@y.test", status: "active", emailed: true, whatsappSignIn: "linked" });
    expect(calls).toEqual([["invite", { email: "x@y.test", phone: "+919845012345", role: "owner", roleId: null }],
      ["added", { token: "tok", email: "x@y.test", name: "Xena", origin: "https://app.acme.test" }],
    ]);
    // Staff with one of the agency's own roles; owners can't take a role_id.
    expect(await t("invite_agency_member")({ agency_id: AG, email: "s@y.test", phone: "+919845012345", role: "staff", role_id: AROLE })).toMatchObject({ role: "staff", roleId: AROLE });
    expect(calls.at(-2)).toEqual(["invite", { email: "s@y.test", phone: "+919845012345", role: "staff", roleId: AROLE }]);
    await expect(t("invite_agency_member")({ agency_id: AG, email: "o@y.test", phone: "+919845012345", role: "owner", role_id: AROLE })).rejects.toThrow(/role_id is for staff/);
    calls.length = 0;
    expect(await t("resend_agency_invitation")({ agency_id: AG, invitation_id: INV, email: false })).toMatchObject({ emailed: false, link: "https://crm.example.test/invite/tok2" });
    await expect(t("revoke_agency_invitation")({ agency_id: AG, invitation_id: OTHER })).rejects.toThrow(/No pending agency invitation/);
    await t("revoke_agency_invitation")({ agency_id: AG, invitation_id: INV });
    expect(calls.at(-1)).toEqual(["revoke", INV]);
  });

  it("links and unlinks clients' ad accounts with the agency's Meta connection", async () => {
    const t = setup("owner", ["agency_sections.meta_ads"]);
    expect(await t("link_client_meta_ad_account")({ agency_id: AG, sub_account_id: SUB, ad_account_id: "act_1" })).toEqual({ id: "row1" });
    expect(calls[0]).toEqual(["link", { agencyId: AG, subAccountId: SUB, userId: "me" }, { adAccountId: "act_1", source: "agency" }]);
    await t("unlink_client_meta_ad_account")({ agency_id: AG, sub_account_id: SUB, ad_account_id: "1" });
    expect(calls.at(-1)).toEqual(["unlink", SUB, "row1"]);
    await expect(t("unlink_client_meta_ad_account")({ agency_id: AG, sub_account_id: SUB, ad_account_id: "act_9" })).rejects.toThrow(/isn't linked/);
  });

  it("the agency's Meta tools need Connect Meta and link ad accounts (agency_meta.connect) for staff", async () => {
    const meta = ["list_agency_meta_ad_accounts", "link_client_meta_ad_account", "unlink_client_meta_ad_account", "disconnect_agency_meta", "disconnect_client_meta"];
    const args = { agency_id: AG, sub_account_id: SUB, ad_account_id: "act_1" };
    // Staff with the Meta Ads section but not the permission: refused before anything is changed.
    let t = setup("staff", ["agency_sections.meta_ads"]);
    for (const name of meta) await expect(t(name)(args), name).rejects.toThrow("Ask your agency owner for the Connect Meta permission.");
    // Without the Meta Ads section at all: the section message.
    t = setup("staff", ["agency_meta.connect"]);
    await expect(t("disconnect_agency_meta")({ agency_id: AG })).rejects.toThrow(/don't have access to this part of the agency/);
    expect(calls).toEqual([]);
    // With it: the same as the owner.
    t = setup("staff", ["agency_sections.meta_ads", "agency_meta.connect"]);
    expect(await t("link_client_meta_ad_account")(args)).toEqual({ id: "row1" });
    await t("unlink_client_meta_ad_account")({ ...args, ad_account_id: "1" });
    // And disconnects a client's own connection (an account the agency manages keeps the data until then).
    expect(await t("disconnect_client_meta")({ agency_id: AG, sub_account_id: SUB })).toEqual({ ok: true });
    expect(calls.map((c) => c[0])).toEqual(["link", "unlink", "disconnect-client"]);
    expect(calls.at(-1)).toEqual(["disconnect-client", SUB]);
  });

  it("changes only the support settings passed, and asks ASR about a client's ticket", async () => {
    const t = setup();
    await t("update_agency_support_settings")({ agency_id: AG, client_chat: true, chat_sub_account_ids: [SUB] });
    expect(calls).toEqual([["support", AG, { clientSupport: "agency", supportEmail: "help@acme.test", clientChat: true }], ["chatAccounts", AG, [SUB]]]);
    await expect(t("ask_asr_about_ticket")({ agency_id: AG, ticket_id: OTHER, question: "Help?" })).rejects.toThrow(/doesn't exist/);
    expect(await t("ask_asr_about_ticket")({ agency_id: AG, ticket_id: T, question: "Help?" })).toMatchObject({ id: "t-new" });
    expect(calls.at(-1)).toEqual(["ticket", expect.objectContaining({ agencyId: AG, subAccountId: SUB, subject: "Client ticket #7: Login", channel: "mcp" })]);
  });
});
