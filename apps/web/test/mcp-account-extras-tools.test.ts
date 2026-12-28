import { beforeEach, describe, expect, it, vi } from "vitest";

// The account settings, onboarding, My profile, Meta Ads settings, bulk review request, project and Project Studio
// document tools added by the MCP audit, with the core functions that touch the database, Meta or email replaced:
// the same checks as the app's actions (module, admin, team side, launcher permission), "only what you pass changes",
// and which core calls run.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PROJECT = "22222222-2222-4333-8444-555555555555";
const TASK = "33333333-2222-4333-8444-555555555555";
const FILE = "44444444-2222-4333-8444-555555555555";
const DOC = "55555555-2222-4333-8444-555555555555";
const DRAFT_DOC = "66666666-2222-4333-8444-555555555555";
const LAUNCH = "77777777-2222-4333-8444-555555555555";
const CLIENT_USER = "88888888-2222-4333-8444-555555555555";
const APP = "99999999-2222-4333-8444-555555555555";
const C1 = "aaaaaaaa-2222-4333-8444-555555555555";
const C2 = "bbbbbbbb-2222-4333-8444-555555555555";
const LINK = "cccccccc-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let profile = { fullName: "Priya", email: "priya@example.test", phone: "+91 98", timeZone: "Asia/Kolkata" };
let tax = { gstin: "29ABCDE1234F1ZW", legalName: "Glow Pvt Ltd", address: "Bengaluru, Karnataka", hsnSac: "9992", gstRate: 18, invoicePrefix: "GLW", emailBuyers: true, complete: true, nextNumber: "GLW/2026-27/0001", logoUrl: null, logoUrlDark: null };
let pendingEmail: { newEmail: string; sentAt: string | null } | null = null;
let calendar: { direct: object | null; composioGoogle: object | null } = { direct: null, composioGoogle: null };
const metaAccount = { id: "row1", agencyId: "a", subAccountId: SUB, adAccountId: "act_123456", accountName: "Shop", currency: "INR", source: "client", resultType: "purchase", resultEvents: ["standard"], campaignFilter: "Sale", pageId: null, pageName: null, instagramUserId: null, instagramUsername: null, position: 0, updatedAt: new Date() };
const studioDoc = (id: string, status: string) => ({
  item: { id, title: "Sales copy", status: "draft", itemType: "document", content: { blocks: [{ type: "text", text: "Hello" }] } },
  current: { id: `rev-${id}`, status, message: null, content: { blocks: [{ type: "text", text: "Frozen" }] }, createdAt: new Date("2026-12-01T00:00:00Z") },
  history: [],
  comments: [],
  links: [{ id: LINK, expiresAt: new Date("2026-12-20T00:00:00Z"), revokedAt: null, lastUsedAt: null, hasPassword: false, older: false }],
});

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    // My profile
    getMyProfileDetails: async () => profile,
    getPreferences: async () => ({ theme: "dark" }),
    saveMyProfile: async (_tx: unknown, userId: string, input: typeof profile, opts: object) => (calls.push(["saveProfile", userId, input, opts]), void (profile = { ...profile, ...input })),
    savePreferences: async (_tx: unknown, userId: string, patch: object) => void calls.push(["prefs", userId, patch]),
    getMyCalendarConnections: async () => ({ active: null, accountEmail: null, lastError: null, composioEnabled: true, ...calendar }),
    getMyZoomConnection: async () => null,
    listMyOAuthApps: async () => [{ id: APP, client_name: "Claude", created_at: new Date("2026-12-01T00:00:00Z"), last_used_at: null }],
    disconnectMyCalendar: async () => void calls.push(["disconnectCalendar"]),
    disconnectMyComposioGoogle: async () => void calls.push(["disconnectComposio"]),
    disconnectMyZoom: async () => void calls.push(["disconnectZoom"]),
    revokeMyOAuthApp: async (_tx: unknown, userId: string, id: string) => void calls.push(["revokeApp", userId, id]),
    // Sign-in email change
    myPendingEmailChange: async () => pendingEmail,
    assertEmailFree: async (_tx: unknown, email: string) => {
      if (email === "taken@example.test") throw new real.UserFacingError(real.EMAIL_TAKEN_MESSAGE);
    },
    cancelEmailChange: async () => (calls.push(["cancelEmail"]), pendingEmail !== null),
    emailChangeLinks: async (p: { currentEmail: string; newEmail: string }) => (calls.push(["links", p.currentEmail, p.newEmail]), { currentTokenHash: "cur-hash", newTokenHash: "new-hash" }),
    listTeamNotifications: async (_tx: unknown, sub: string, userId: string) => (calls.push(["alerts", sub, userId]), [{ id: "n1", kind: "whatsapp_down", title: "WhatsApp unlinked", body: "Scan again", link: `/s/${sub}/conversations`, createdAt: new Date("2026-12-02T00:00:00Z") }]),
    markTeamNotificationRead: async (_tx: unknown, sub: string, id: string) => void calls.push(["dismiss", sub, id]),
    // GST profile
    getTaxProfile: async () => tax,
    saveTaxProfile: async (_tx: unknown, _scope: unknown, input: object) => (calls.push(["saveTax", input]), void (tax = { ...tax, ...input })),
    // Settings → AI
    getAiConnection: async () => ({ own: [{ provider: "anthropic", model: "claude-sonnet-5-5", keyHint: "…abcd", updatedAt: new Date("2026-12-01T00:00:00Z") }], agency: "none", inUse: { provider: "anthropic", model: "claude-sonnet-5-5", keyHint: "…abcd", updatedAt: new Date(), source: "account", label: "Claude (Anthropic)" } }),
    listAiCredentials: async () => [{ id: "k1", provider: "anthropic", model: "claude-sonnet-5-5", keyHint: "…abcd", updatedAt: new Date() }],
    listApiTokens: async () => [{ id: LINK, name: "Priya's Claude", createdAt: new Date(), lastUsedAt: null, ownerName: "Priya" }],
    setAiModel: async (_tx: unknown, sub: string, provider: string, model: string) => void calls.push(["model", sub, provider, model]),
    deleteAiCredential: async (_tx: unknown, sub: string, provider: string) => void calls.push(["deleteKey", sub, provider]),
    revokeApiToken: async (_tx: unknown, sub: string, id: string) => void calls.push(["revokeToken", sub, id]),
    // Onboarding
    accountIntakeForm: async () => ({ sections: real.INTAKE_SECTIONS, uploads: [] }),
    getClientIntake: async () => ({ answers: { contact: { firstName: "Priya" } }, status: "in_progress", completion: 20, submittedAt: null, updatedAt: null, secretsSaved: [] }),
    listIntakeUploads: async () => [{ id: FILE, kind: "logo", name: "logo.png", url: "https://cdn.test/logo.png", mime: "image/png", sizeBytes: 10, createdAt: "2026-12-01" }],
    listIntakeQuestionFiles: async () => [],
    saveIntakeSection: async (_tx: unknown, _scope: unknown, key: string, values: object) => (calls.push(["saveSection", key, values]), { status: "in_progress", completion: 40, answers: { business: values } }),
    applyIntakeTaxProfile: async () => (calls.push(["intakeTax"]), "pending"),
    syncIntakeSteps: async () => ["worksheet"],
    submitIntake: async () => (calls.push(["submit"]), { status: "submitted", completion: 100 }),
    // The client's own submit also posts their Team Chat line (onboarding-submit.ts); the team's doesn't.
    submitOnboarding: async (_tx: unknown, scope: { subAccountId: string }, opts: { clientSide: boolean }) => (
      calls.push(["submit", opts.clientSide], ["complete", scope.subAccountId]),
      { status: "submitted", completion: 100, ticked: ["worksheet"], complete: true, unlocked: true, firstSubmit: true, chatMessageId: opts.clientSide ? "m1" : null }
    ),
    removeIntakeUpload: async (_tx: unknown, sub: string, id: string) => void calls.push(["removeFile", sub, id]),
    setClientTaskDone: async (_tx: unknown, id: string, done: boolean) => void calls.push(["step", id, done]),
    completeOnboarding: async (_tx: unknown, sub: string) => (calls.push(["complete", sub]), { complete: true, unlocked: true }),
    // Projects (team side)
    getProject: async (_tx: unknown, _sub: string, id: string) => (id === PROJECT ? { id, name: "Webinar", phases: [] } : null),
    applyProjectTemplate: async (_tx: unknown, _scope: unknown, id: string, type: string, replace: boolean) => void calls.push(["template", id, type, replace]),
    teamApplyIntakeTaxProfile: async () => (calls.push(["teamTax"]), "saved"),
    teamConnectIntakeGateway: async () => (calls.push(["teamGateway"]), "connected"),
    intakeLinkRecipients: async () => [{ userId: CLIENT_USER, name: "Client", email: "client@example.test" }],
    // Meta Ads
    getMetaLink: async () => ({ tokenHint: "abcd", tokenSource: "system_user" }),
    metaAccountClient: async () => ({ ns: "client" }),
    agencyMetaClient: async () => ({ ns: "agency" }),
    listMetaAdAccounts: async () => [metaAccount],
    pickableMetaAdAccounts: async () => [
      { id: "act_123456", name: "Shop", currency: "INR", timezone: null, business: null, source: "client" },
      { id: "act_456789", name: "Courses", currency: "INR", timezone: null, business: "Agency", source: "agency" },
    ],
    linkVisibleMetaAdAccount: async (_tx: unknown, _scope: unknown, input: object, client: { ns: string } | null) => (calls.push(["link", input, client?.ns]), "row2"),
    removeMetaAdAccount: async (_tx: unknown, sub: string, id: string) => void calls.push(["unlink", sub, id]),
    updateMetaAdAccountSettings: async (_tx: unknown, _sub: string, id: string, data: object) => void calls.push(["metaSettings", id, data]),
    listCustomConversions: async () => [{ id: "999", name: "Lead form", event: "LEAD" }],
    launchBuilderData: async () => ({ account: { id: "act_123456", name: "Shop", currency: "INR", timezone: null }, pages: [{ id: "111", name: "Shop page", instagram: { id: "222", username: "shop" } }], instagram: [], pixels: [] }),
    saveMetaIdentity: async (_tx: unknown, _sub: string, data: object, adAccountId: string) => void calls.push(["identity", data, adAccountId]),
    deleteMetaLaunchDraft: async (_tx: unknown, sub: string, id: string) => void calls.push(["deleteDraft", sub, id]),
    // Reputation
    bulkReviewRequests: async (_tx: unknown, _scope: unknown, input: { ids: string[]; channel: string }) => (calls.push(["bulk", input.ids, input.channel]), { queued: [{ id: "q1" }, { id: "q2" }], recent: 1, unreachable: 0, outsideWindow: 0 }),
    deliverMessage: async (_tx: unknown, q: { id: string }) => (q.id === "q2" ? "failed" : "sent"),
    // Project Studio documents
    listStudioItems: async () => [{ id: DOC, title: "Sales copy", status: "draft", itemType: "document", updatedAt: new Date(), approvedReviewId: null }],
    getStudioItem: async (_tx: unknown, _sub: string, id: string) => (id === DOC ? studioDoc(DOC, "in_review") : id === DRAFT_DOC ? studioDoc(DRAFT_DOC, "approved") : null),
    listStudioVersions: async () => [{ version: 1, title: "Sales copy", created_at: "2026-12-01T00:00:00Z", author: "Priya" }],
    createStudioItem: async (_tx: unknown, _scope: unknown, title: string) => (calls.push(["createDoc", title]), DOC),
    updateStudioItem: async (_tx: unknown, id: string, input: { title: string; content: unknown }) => void calls.push(["updateDoc", id, input.title, input.content]),
    restoreStudioVersion: async (_tx: unknown, id: string, v: number) => void calls.push(["restore", id, v]),
    reviewComment: async (_tx: unknown, reviewId: string, body: string) => (calls.push(["comment", reviewId, body]), "c1"),
    reviewEditCopy: async (_tx: unknown, reviewId: string, content: unknown) => void calls.push(["editCopy", reviewId, content]),
    createReviewLink: async (_tx: unknown, reviewId: string) => (calls.push(["newLink", reviewId]), "tok123"),
    revokeReviewLink: async (_tx: unknown, id: string) => void calls.push(["revokeLink", id]),
  };
});
vi.mock("@/lib/auth-email-delivery", () => ({ deliverAuthEmails: async (payload: unknown, origin: string) => (calls.push(["deliver", payload, origin]), { ok: true }) }));
vi.mock("@/lib/supabase/sign-in-link", () => ({ sendSignInLink: async (email: string, next: string) => (calls.push(["signInLink", email, next]), "sent") }));

const { accountExtraTools } = await import("../src/lib/mcp/tools-account-extras");
const { projectTools } = await import("../src/lib/mcp/tools-projects");
const { metaAdsTools } = await import("../src/lib/mcp/tools-meta-ads");
const { reputationTools } = await import("../src/lib/mcp/tools-reputation");
const { studioTools } = await import("../src/lib/mcp/tools-studio");

type Access = { level?: string; modules?: string[]; permissions?: string[]; agencyMember?: boolean; kind?: string };
function setup(access: Access = {}) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  // app.can_client_meta (clientMetaAccess): a self-managed account, where its admins may change Meta.
  const metaTx = { execute: async () => [{ managed: false, allowed: (access.level ?? "admin") !== "user" }] };
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(metaTx),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({
      level: access.level ?? "admin",
      modules: access.modules ?? ["onboarding", "projects", "meta_ads", "reputation", "project_studio"],
      permissions: access.permissions ?? ["meta_ads.launch"],
      agencyMember: access.agencyMember ?? true,
      subAccount: { kind: access.kind ?? "client", timezone: "Asia/Kolkata" },
      scope: { agencyId: "a", subAccountId: SUB, userId: "u" },
    }),
  };
  for (const register of [accountExtraTools, projectTools, metaAdsTools, reputationTools, studioTools]) register(tool, ctx as never);
  return (name: string) => {
    const run = tools.get(name);
    if (!run) throw new Error(`no tool ${name}`);
    return run;
  };
}

beforeEach(() => {
  calls.length = 0;
  profile = { fullName: "Priya", email: "priya@example.test", phone: "+91 98", timeZone: "Asia/Kolkata" };
  calendar = { direct: null, composioGoogle: null };
});

describe("My profile tools", () => {
  it("reads the profile and changes only what's passed", async () => {
    const t = setup();
    expect(await t("get_my_profile")({})).toMatchObject({ fullName: "Priya", email: "priya@example.test", theme: "dark" });
    await expect(t("update_my_profile")({})).rejects.toThrow(/at least one/);
    expect(await t("update_my_profile")({ phone: "" })).toMatchObject({ fullName: "Priya", phone: "", timeZone: "Asia/Kolkata" });
    expect(calls).toEqual([["saveProfile", "u", { fullName: "Priya", phone: "", timeZone: "Asia/Kolkata" }, { signIn: false }]]);
    await t("set_my_theme")({ theme: "light" });
    expect(calls.at(-1)).toEqual(["prefs", "u", { theme: "light" }]);
  });

  it("changes only your own sign-in email: checks the address, sends both branded links, shows and cancels the pending change", async () => {
    const t = setup();
    pendingEmail = null;
    await expect(t("request_email_change")({ new_email: "not-an-email" })).rejects.toThrow(/valid email/);
    await expect(t("request_email_change")({ new_email: " PRIYA@example.test " })).rejects.toThrow(/already your sign-in email/);
    await expect(t("request_email_change")({ new_email: "taken@example.test" })).rejects.toThrow(/Another account already uses/);
    expect(calls).toEqual([]);

    const out = await t("request_email_change")({ new_email: " Priya.New@Example.test " });
    expect(out).toMatchObject({ pendingEmail: "priya.new@example.test", currentEmail: "priya@example.test" });
    expect(calls).toEqual([
      ["links", "priya@example.test", "priya.new@example.test"],
      [
        "deliver",
        {
          user: { id: "u", email: "priya@example.test", new_email: "priya.new@example.test" },
          email_data: { email_action_type: "email_change", token_hash: "new-hash", token_hash_new: "cur-hash", redirect_to: "https://crm.example.test/auth/confirm?next=%2Faccount" },
        },
        "https://crm.example.test",
      ],
    ]);

    // A resend within the minute waits; the profile shows what's pending.
    pendingEmail = { newEmail: "priya.new@example.test", sentAt: new Date().toISOString() };
    await expect(t("request_email_change")({ new_email: "priya.new@example.test" })).rejects.toThrow(/Try again in \d+ seconds/);
    expect(await t("get_my_profile")({})).toMatchObject({ email: "priya@example.test", pendingEmail: "priya.new@example.test" });

    calls.length = 0;
    expect(await t("cancel_email_change")({})).toMatchObject({ cancelled: true });
    pendingEmail = null;
    expect(await t("cancel_email_change")({})).toMatchObject({ cancelled: false });
    expect(calls).toEqual([["cancelEmail"], ["cancelEmail"]]);
  });

  it("disconnects only what is connected, and lists connected AI apps", async () => {
    const t = setup();
    expect(await t("list_my_connections")({})).toMatchObject({ calendar: { googleOrOutlook: null }, zoom: null, aiApps: [{ id: APP, name: "Claude" }] });
    await expect(t("disconnect_my_calendar")({ which: "google_or_outlook" })).rejects.toThrow(/No Google or Outlook/);
    await expect(t("disconnect_my_calendar")({ which: "google_via_composio" })).rejects.toThrow(/isn't connected through Composio/);
    await expect(t("disconnect_my_zoom")({})).rejects.toThrow(/Zoom isn't connected/);
    expect(calls).toEqual([]);
    calendar = { direct: { provider: "google", accountEmail: "p@g.test", lastError: null, lastSyncedAt: null }, composioGoogle: { status: "active", accountEmail: null, lastError: null } };
    await t("disconnect_my_calendar")({ which: "google_or_outlook" });
    await t("disconnect_my_calendar")({ which: "google_via_composio" });
    await t("disconnect_my_ai_app")({ app_id: APP });
    expect(calls).toEqual([["disconnectCalendar"], ["disconnectComposio"], ["revokeApp", "u", APP]]);
  });

  it("lists and dismisses the person's own alerts in the account", async () => {
    const t = setup({ modules: [] });
    expect(await t("list_my_alerts")({ sub_account_id: SUB })).toEqual([expect.objectContaining({ id: "n1", link: `https://crm.example.test/s/${SUB}/conversations` })]);
    await t("dismiss_my_alert")({ sub_account_id: SUB, alert_id: "n1" });
    expect(calls).toEqual([["alerts", SUB, "u"], ["dismiss", SUB, "n1"]]);
  });
});

describe("Account settings tools", () => {
  it("changes only the GST fields passed", async () => {
    const t = setup();
    expect(await t("get_tax_profile")({ sub_account_id: SUB })).toMatchObject({ gstin: "29ABCDE1234F1ZW", nextInvoiceNumber: "GLW/2026-27/0001" });
    await expect(t("update_tax_profile")({ sub_account_id: SUB })).rejects.toThrow(/at least one/);
    await t("update_tax_profile")({ sub_account_id: SUB, invoice_prefix: "ABC", hsn_sac: null });
    expect(calls).toEqual([["saveTax", { gstin: "29ABCDE1234F1ZW", legalName: "Glow Pvt Ltd", address: "Bengaluru, Karnataka", hsnSac: null, gstRate: 18, invoicePrefix: "ABC", emailBuyers: true }]]);
  });

  it("AI settings are for admins, never show keys or links, and check what they remove", async () => {
    await expect(setup({ level: "user" })("get_ai_settings")({ sub_account_id: SUB })).rejects.toThrow(/Only admins/);
    const t = setup();
    const got = await t("get_ai_settings")({ sub_account_id: SUB });
    expect(got).toMatchObject({ keys: [{ provider: "anthropic", model: "claude-sonnet-5-5" }], connectionLinks: [{ id: LINK, name: "Priya's Claude" }] });
    expect(JSON.stringify(got)).not.toContain("abcd");
    await t("set_ai_model")({ sub_account_id: SUB, provider: "anthropic", model: "claude-opus-5-5" });
    await expect(t("delete_ai_key")({ sub_account_id: SUB, provider: "openai" })).rejects.toThrow(/no key saved/);
    await t("delete_ai_key")({ sub_account_id: SUB, provider: "anthropic" });
    await expect(t("revoke_ai_connection_link")({ sub_account_id: SUB, link_id: APP })).rejects.toThrow(/No active connection link/);
    await t("revoke_ai_connection_link")({ sub_account_id: SUB, link_id: LINK });
    expect(calls).toEqual([["model", SUB, "anthropic", "claude-opus-5-5"], ["deleteKey", SUB, "anthropic"], ["revokeToken", SUB, LINK]]);
  });
});

describe("Client onboarding tools", () => {
  it("need Client onboarding", async () => {
    await expect(setup({ modules: ["contacts"] })("get_onboarding_form")({ sub_account_id: SUB })).rejects.toThrow(/Onboarding isn't turned on/);
  });

  it("show the questions with answers but never a secret, and save a section like the form", async () => {
    const t = setup({ agencyMember: false });
    const form = (await t("get_onboarding_form")({ sub_account_id: SUB })) as { sections: { key: string; questions: { key: string; value?: unknown; note?: string }[] }[]; files: { id: string }[] };
    expect(form.sections[0]!.questions.find((q) => q.key === "firstName")).toMatchObject({ value: "Priya" });
    expect(form.files).toEqual([expect.objectContaining({ id: FILE })]);
    for (const q of form.sections.flatMap((s) => s.questions)) if ("note" in q) expect(q).not.toHaveProperty("value");
    expect(await t("save_onboarding_answers")({ sub_account_id: SUB, section_key: "business", answers: { gstin: "x" } })).toMatchObject({ completion: 40, stepsTicked: ["worksheet"], note: expect.stringMatching(/GST details are saved/) });
    expect(await t("submit_onboarding_form")({ sub_account_id: SUB })).toMatchObject({ status: "submitted", onboardingComplete: true, appUnlocked: true, teamChatPosted: true });
    await t("remove_onboarding_file")({ sub_account_id: SUB, file_id: FILE });
    expect(await t("set_onboarding_step")({ sub_account_id: SUB, task_id: TASK, done: true })).toMatchObject({ onboardingComplete: true });
    expect(await t("set_onboarding_step")({ sub_account_id: SUB, task_id: TASK, done: false })).toMatchObject({ onboardingComplete: false });
    expect(calls).toEqual([["saveSection", "business", { gstin: "x" }], ["intakeTax"], ["submit", true], ["complete", SUB], ["removeFile", SUB, FILE], ["step", TASK, true], ["complete", SUB], ["step", TASK, false]]);
  });
});

describe("Project and intake tools (team side)", () => {
  it("refuse the client side and people without Projects", async () => {
    await expect(setup({ agencyMember: false })("apply_intake_gst_details")({ sub_account_id: SUB })).rejects.toThrow(/Only your agency's team/);
    await expect(setup({ modules: ["onboarding"] })("apply_project_template")({ sub_account_id: SUB, project_id: PROJECT, template: "vsl_call", replace: false })).rejects.toThrow(/Project overview isn't turned on/);
    expect(calls).toEqual([]);
  });

  it("apply a template, the client's GST details and Razorpay keys, and email the form link to the client's own people", async () => {
    const t = setup();
    await expect(t("apply_project_template")({ sub_account_id: SUB, project_id: TASK, template: "vsl_call", replace: false })).rejects.toThrow(/No project/);
    await t("apply_project_template")({ sub_account_id: SUB, project_id: PROJECT, template: "vsl_call", replace: true });
    await t("apply_intake_gst_details")({ sub_account_id: SUB });
    await t("connect_intake_razorpay")({ sub_account_id: SUB });
    await expect(t("send_onboarding_form_link")({ sub_account_id: SUB, user_id: PROJECT })).rejects.toThrow(new RegExp(`People who can: Client \\(${CLIENT_USER}\\)`));
    expect(await t("send_onboarding_form_link")({ sub_account_id: SUB, user_id: CLIENT_USER })).toEqual({ sent: true, to: "client@example.test" });
    expect(calls).toEqual([["template", PROJECT, "vsl_call", true], ["teamTax"], ["teamGateway"], ["signInLink", "client@example.test", `/s/${SUB}/dashboard/onboarding`]]);
  });
});

describe("Meta Ads settings tools", () => {
  it("are for admins with Meta Ads; agency connections only for agency members", async () => {
    await expect(setup({ level: "user" })("link_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_456789", source: "agency" })).rejects.toThrow(/Only admins/);
    await expect(setup({ modules: ["contacts"] })("unlink_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_123456" })).rejects.toThrow(/Meta Ads isn't turned on/);
    await expect(setup({ level: "admin" })("link_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_456789", source: "agency" })).rejects.toThrow(/Only your agency/);
    expect(calls).toEqual([]);
  });

  it("list, link and unlink ad accounts", async () => {
    const t = setup({ level: "agency_owner" });
    expect(await t("list_linkable_meta_ad_accounts")({ sub_account_id: SUB })).toEqual([expect.objectContaining({ id: "act_123456", linked: true }), expect.objectContaining({ id: "act_456789", source: "agency", linked: false })]);
    await t("link_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_456789", source: "agency" });
    await t("unlink_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_123456" });
    await expect(t("unlink_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_999999" })).rejects.toThrow(/isn't linked/);
    expect(calls).toEqual([["link", { adAccountId: "act_456789", source: "agency" }, "agency"], ["unlink", SUB, "row1"]]);
  });

  it("change result settings keeping the rest, set the identity from the account's own Pages, and delete drafts with the launcher permission", async () => {
    const t = setup();
    expect(await t("list_meta_custom_conversions")({ sub_account_id: SUB })).toEqual([{ id: "999", name: "Lead form", event: "LEAD", resultEvent: "cc:999" }]);
    await t("update_meta_ad_account_settings")({ sub_account_id: SUB, result_events: ["standard", "cc:999"] });
    await expect(t("set_meta_ad_identity")({ sub_account_id: SUB, page_id: "333" })).rejects.toThrow(/Shop page \(111\)/);
    await t("set_meta_ad_identity")({ sub_account_id: SUB, page_id: "111", instagram_user_id: "222" });
    await expect(setup({ permissions: [] })("delete_meta_campaign_draft")({ sub_account_id: SUB, launch_id: LAUNCH })).rejects.toThrow(/permission to create Meta campaigns/);
    await t("delete_meta_campaign_draft")({ sub_account_id: SUB, launch_id: LAUNCH });
    expect(calls).toEqual([
      ["metaSettings", "row1", { resultType: "purchase", resultEvents: ["standard", "cc:999"], campaignFilter: "Sale" }],
      ["identity", { pageId: "111", pageName: "Shop page", instagramUserId: "222", instagramUsername: "shop" }, "act_123456"],
      ["deleteDraft", SUB, LAUNCH],
    ]);
  });
});

describe("Bulk review requests", () => {
  it("need Reputation, and count sent, failed and skipped", async () => {
    await expect(setup({ modules: [] })("send_review_requests")({ sub_account_id: SUB, contact_ids: [C1], channel: "email" })).rejects.toThrow(/Reputation isn't turned on/);
    expect(await setup()("send_review_requests")({ sub_account_id: SUB, contact_ids: [C1, C2], channel: "email" })).toEqual({ sent: 1, failed: 1, skipped: { askedInLastWeek: 1, unreachable: 0, outsideWhatsAppWindow: 0 } });
    expect(calls).toEqual([["bulk", [C1, C2], "email"]]);
  });
});

describe("Project Studio document tools", () => {
  it("need Project Studio and a document in this account", async () => {
    await expect(setup({ modules: [] })("list_studio_documents")({ sub_account_id: SUB })).rejects.toThrow(/Project Studio isn't turned on/);
    await expect(setup()("update_studio_document")({ sub_account_id: SUB, item_id: PROJECT, title: "X" })).rejects.toThrow(/No Project Studio document/);
  });

  it("create, read and update documents; only what's passed changes", async () => {
    const t = setup();
    expect(await t("get_studio_document")({ sub_account_id: SUB, item_id: DOC })).toMatchObject({ text: "Hello", review: { status: "in_review", text: "Frozen" }, reviewLinks: [{ id: LINK }], versions: [{ version: 1 }] });
    await t("create_studio_document")({ sub_account_id: SUB, title: "Ad copy", text: "One\n\nTwo" });
    await t("update_studio_document")({ sub_account_id: SUB, item_id: DOC, title: "New title" });
    await t("restore_studio_version")({ sub_account_id: SUB, item_id: DOC, version: 1 });
    expect(calls).toEqual([
      ["createDoc", "Ad copy"],
      ["updateDoc", DOC, "Ad copy", { blocks: [{ type: "text", text: "One" }, { type: "text", text: "Two" }] }],
      ["updateDoc", DOC, "New title", { blocks: [{ type: "text", text: "Hello" }] }],
      ["restore", DOC, 1],
    ]);
  });

  it("comments, edits the copy and makes guest links only while in review", async () => {
    const t = setup();
    await expect(t("comment_on_studio_review")({ sub_account_id: SUB, item_id: DRAFT_DOC, comment: "Hi" })).rejects.toThrow(/isn't in review/);
    await expect(t("create_studio_review_link")({ sub_account_id: SUB, item_id: DRAFT_DOC })).rejects.toThrow(/isn't in review/);
    await t("comment_on_studio_review")({ sub_account_id: SUB, item_id: DOC, comment: "Shorter headline" });
    await t("edit_studio_review_copy")({ sub_account_id: SUB, item_id: DOC, text: "Fixed" });
    expect(await t("create_studio_review_link")({ sub_account_id: SUB, item_id: DOC })).toMatchObject({ guestUrl: "https://crm.example.test/review/tok123" });
    await expect(t("revoke_studio_review_link")({ sub_account_id: SUB, item_id: DOC, link_id: APP })).rejects.toThrow(/No review link/);
    await t("revoke_studio_review_link")({ sub_account_id: SUB, item_id: DOC, link_id: LINK });
    expect(calls).toEqual([
      ["comment", `rev-${DOC}`, "Shorter headline"],
      ["editCopy", `rev-${DOC}`, { blocks: [{ type: "text", text: "Fixed" }] }],
      ["newLink", `rev-${DOC}`],
      ["revokeLink", LINK],
    ]);
  });
});
