import "server-only";
import {
  AGENCY_META_DENIED,
  addDomainToVercel,
  agencyAppDomain,
  agencyAppOrigin,
  agencyEmailBrand,
  agencyMetaClient,
  assignStaff,
  canConnectAgencyMeta,
  canSeeAgencySection,
  cancelAgencySubscription,
  changeAgencyPlan,
  checkDomainOnVercel,
  createRole,
  deleteRole,
  editSkillPrompt,
  emailUsageByAccount,
  GEN_PROVIDERS,
  getAgencyAccess,
  getAgencyBillingProfile,
  getAgencySubscription,
  getAgencySupportSettings,
  AI_LEAD_CHECK_SCOPES,
  getAiLeadCheckAccounts,
  getLeadCheckAccounts,
  getMailboxChecker,
  getPhoneChecker,
  getRouting,
  getSkill,
  getSpend,
  getSupportThread,
  INVITE_VALID_DAYS,
  invitationEmail,
  invitationForResend,
  inviteToAgency,
  JOB_TYPES,
  linkVisibleMetaAdAccount,
  listAdAccounts,
  listAgencyAiKeys,
  listAgencyInvoices,
  listAgencyStaffAccess,
  listBudgets,
  listClientChatAccounts,
  listPendingInvitations,
  listPrices,
  listRoles,
  listSkills,
  listSubAccounts,
  LEAD_CHECK_SCOPES,
  MAILBOX_PROVIDERS,
  openSupportTicket,
  PAID_PLANS,
  removeAgencyAiKey,
  removeAgencyAppDomain,
  removeDomainFromVercel,
  removeClientMetaToken,
  removeMetaAdAccount,
  removeMetaConnection,
  renameRole,
  resetSystemRole,
  renewInvitation,
  resumeEmailSending,
  revokeInvitation,
  saasOverview,
  saveAgencyBillingProfile,
  saveAgencySupportSettings,
  saveAiLeadCheckAccounts,
  saveLeadCheckAccounts,
  saveMailboxChecker,
  savePhoneChecker,
  saveSystemRole,
  sendPlatformEmail,
  setAgencyAiModel,
  setAgencyAppDomain,
  setAgencyAppDomainStatus,
  setAgencyWide,
  setBudget,
  setClientChatAccounts,
  setClientGraceDays,
  setClientPaused,
  saasPlanOptions,
  saasPlanPaymentLink,
  setEmailMonthlyCap,
  setPrice,
  setRoleDefault,
  setRolePermission,
  setRouting,
  setSubAccountAgencyAi,
  testPhoneChecker,
  NO_AGENCY_SECTION,
  UserFacingError,
  listMetaAdAccounts,
  type AgencyAccess,
} from "@asr/core";
import { z } from "zod";
import { purgeAppDomainBrands } from "@/lib/app-domain";
import { addToTeam, phoneArg } from "./add-to-team";
import { iso, type McpCtx, type ToolFn } from "./context";

/**
 * Agency pages the connector didn't reach yet (docs/MCP-TOOLS.md "Agency pages"): AI settings, spend and skills; selling
 * client accounts (grace days, pausing); Plan & usage (email limits per client account, the agency's billing details
 * and ASR plan); the white-label app domain and the form mailbox and phone checkers; agency roles and staff access; agency
 * invitations; linking clients' Meta ad accounts with the agency's connection; and the agency's client support
 * settings. Each mirrors the app's server action: the same @asr/core function, as the person under RLS, with the
 * database's own permission checks (and the page's owner checks where the action has them). Secrets (AI and mailbox
 * checker keys, the Twilio account, Meta tokens) are never taken or returned.
 */
export function agencyExtraTools(tool: ToolFn, ctx: McpCtx) {
  const member = async (agencyId: string): Promise<AgencyAccess> => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You're not a member of that agency.");
    return access;
  };
  /** Owners (and super admins), as the app's owner-only actions check. */
  const owner = async (agencyId: string, message: string) => {
    const access = await member(agencyId);
    if (access.role === "staff") throw new UserFacingError(message);
    return access;
  };
  /** One of the agency's client accounts. */
  const client = async (agencyId: string, subAccountId: string) => {
    await member(agencyId);
    const s = (await ctx.as((tx) => listSubAccounts(tx, agencyId))).find((x) => x.id === subAccountId);
    if (!s) throw new UserFacingError("That client account isn't in this agency (list_agency_clients shows them).");
    return s;
  };
  /**
   * The agency's Meta connection and linking client ad accounts with it, as the Meta Ads page: the agency's owners and
   * roles with "Connect Meta and link ad accounts" (agency_meta.connect; the database checks app.can_agency_meta).
   */
  const agencyMeta = async (agencyId: string) => {
    const access = await member(agencyId);
    if (!canSeeAgencySection(access, "meta_ads")) throw new UserFacingError(NO_AGENCY_SECTION);
    if (!canConnectAgencyMeta(access)) throw new UserFacingError(AGENCY_META_DENIED);
    return access;
  };
  const page = (agencyId: string, path: string) => `${ctx.origin}/agency/${agencyId}/${path}`;
  const provider = z.enum(GEN_PROVIDERS);

  // ── AI settings (Agency → AI settings, AI spend, AI skills; docs/AI-GENERATORS.md) ──
  const aiSettingsAccess = async (agencyId: string) => {
    const a = await member(agencyId);
    if (!(a.role === "platform_admin" || a.permissions.includes("ai_settings.manage"))) throw new UserFacingError("Only people with the AI settings permission can see the agency's AI settings.");
    return a;
  };

  tool(
    "get_agency_ai_settings",
    "The agency's AI settings (people with the AI settings permission): which providers have a key saved (never the key) and the model client accounts use with it, which provider and model each job type uses (routing), " +
      "the price per model in US dollars (per million tokens; per image by quality), and every client account with whether it may use the agency's keys, its monthly cap and its spend this month.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await aiSettingsAccess(agency_id);
      const d = await ctx.as(async (tx) => ({
        keys: await listAgencyAiKeys(tx, agency_id),
        routing: await getRouting(tx, agency_id),
        prices: await listPrices(tx, agency_id),
        spend: await getSpend(tx, { agencyId: agency_id }),
        subs: await listSubAccounts(tx, agency_id),
        caps: await listBudgets(tx, agency_id),
      }));
      return {
        keys: d.keys.map((k) => ({ provider: k.provider, model: k.model ?? null })),
        routing: d.routing,
        prices: d.prices.map((p) => ({
          provider: p.provider,
          model: p.model,
          version: p.version,
          agencyPrice: p.overridden,
          inputPerMtok: Number(p.input_per_mtok),
          outputPerMtok: Number(p.output_per_mtok),
          cacheReadPerMtok: Number(p.cache_read_per_mtok),
          cacheWritePerMtok: Number(p.cache_write_per_mtok),
          perImage: p.per_image,
          batchMultiplier: Number(p.batch_multiplier),
        })),
        accounts: d.subs.map((s) => ({ id: s.id, name: s.name, usesAgencyAi: s.agencyAi, monthlyCapUsd: d.caps.get(s.id) ?? null, spendThisMonthUsd: d.spend.bySubAccount.find((r) => r.sub_account_id === s.id)?.cost ?? 0 })),
        url: page(agency_id, "ai"),
      };
    },
    { readOnly: true },
  );

  tool(
    "set_ai_key_model",
    "Choose the model client accounts use with one of the agency's AI keys (model null: the provider's default). The key itself is added in the app. People with the AI settings permission.",
    { agency_id: z.uuid(), provider, model: z.string().max(100).nullable() },
    async ({ agency_id, provider: p, model }) => {
      await member(agency_id);
      await ctx.as((tx) => setAgencyAiModel(tx, agency_id, p, model));
      return { ok: true };
    },
  );

  tool(
    "remove_ai_key",
    "Remove the agency's key for one AI provider. Client accounts that use the agency's AI lose that provider until a key is added again in the app. People with the AI settings permission. Ask the user first.",
    { agency_id: z.uuid(), provider },
    async ({ agency_id, provider: p }) => {
      await member(agency_id);
      await ctx.as((tx) => removeAgencyAiKey(tx, agency_id, p));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "set_ai_routing",
    `Which provider and model a job type uses in every client account (${JOB_TYPES.join(", ")}). People with the AI settings permission.`,
    { agency_id: z.uuid(), job_type: z.enum(JOB_TYPES), provider, model: z.string().min(2).max(100) },
    async ({ agency_id, job_type, provider: p, model }) => {
      await member(agency_id);
      await ctx.as((tx) => setRouting(tx, agency_id, job_type, p, model));
      return { ok: true };
    },
  );

  tool(
    "set_ai_price",
    "Set the agency's own price for one model (US dollars per million tokens; per_image by quality, e.g. {\"medium\": 0.04}; batch_multiplier 0-1). It's a new price version: earlier usage keeps the price it was charged at. People with the AI settings permission.",
    {
      agency_id: z.uuid(),
      provider,
      model: z.string().min(2).max(100),
      input_per_mtok: z.number().min(0).max(10_000),
      output_per_mtok: z.number().min(0).max(10_000),
      cache_read_per_mtok: z.number().min(0).max(10_000).default(0),
      cache_write_per_mtok: z.number().min(0).max(10_000).default(0),
      per_image: z.record(z.string().max(40), z.number().min(0).max(100)).default({}),
      batch_multiplier: z.number().min(0).max(1).default(1),
    },
    async (a) => {
      await member(a.agency_id);
      await ctx.as((tx) =>
        setPrice(tx, a.agency_id, {
          provider: a.provider,
          model: a.model,
          inputPerMtok: a.input_per_mtok,
          outputPerMtok: a.output_per_mtok,
          cacheReadPerMtok: a.cache_read_per_mtok,
          cacheWritePerMtok: a.cache_write_per_mtok,
          perImage: a.per_image,
          batchMultiplier: a.batch_multiplier,
        }),
      );
      return { ok: true };
    },
  );

  tool(
    "set_ai_budget",
    "A client account's monthly AI cap in US dollars (null: no cap). Its owners are emailed at 80%; AI jobs stop at the cap until next month. People with the AI settings permission.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), monthly_cap_usd: z.number().min(0).max(1_000_000).nullable() },
    async ({ agency_id, sub_account_id, monthly_cap_usd }) => {
      await client(agency_id, sub_account_id);
      await ctx.as((tx) => setBudget(tx, sub_account_id, monthly_cap_usd));
      return { ok: true };
    },
  );

  tool(
    "set_client_agency_ai",
    "Whether a client account may use the agency's AI keys when it has none of its own (it can always add its own in its Settings → AI). People with the AI settings permission.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), on: z.boolean() },
    async ({ agency_id, sub_account_id, on }) => {
      await client(agency_id, sub_account_id);
      await ctx.as((tx) => setSubAccountAgencyAi(tx, sub_account_id, on));
      return { ok: true };
    },
  );

  tool(
    "get_ai_spend",
    "What the AI generators cost (US dollars, India time), month to date or for month (YYYY-MM): the total and the breakdown per client account (with its cap), person, project, model and day, and the costliest jobs. Agency members.",
    { agency_id: z.uuid(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() },
    async ({ agency_id, month }) => {
      await member(agency_id);
      const s = await ctx.as((tx) => getSpend(tx, { agencyId: agency_id }, month));
      return { month: month ?? null, ...s, url: page(agency_id, `ai/spend${month ? `?month=${month}` : ""}`) };
    },
    { readOnly: true },
  );

  const skillsAccess = async (agencyId: string) => {
    const a = await member(agencyId);
    if (!(a.role === "platform_admin" || a.permissions.includes("ai_settings.manage") || a.permissions.includes("ai_skills.manage"))) throw new UserFacingError("Only people with the AI settings or AI skills permission can see the agency's AI skills.");
  };
  const skillIn = async (agencyId: string, skillId: string) => {
    await skillsAccess(agencyId);
    const s = (await ctx.as((tx) => listSkills(tx, agencyId))).find((x) => x.id === skillId);
    if (!s) throw new UserFacingError("No skill with that id for this agency (list_ai_skills shows them).");
    return s;
  };

  tool(
    "list_ai_skills",
    "The AI skills (the prompts behind each generator) in force for the agency: its own latest version, else the platform's. get_ai_skill gives one's prompt.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await skillsAccess(agency_id);
      const rows = await ctx.as((tx) => listSkills(tx, agency_id));
      return { skills: rows.map((s) => ({ id: s.id, slug: s.slug, title: s.title, kind: s.kind, version: s.version, agencyVersion: s.overridden, references: s.references, savedAt: iso(s.created_at) })), url: page(agency_id, "ai/skills") };
    },
    { readOnly: true },
  );

  tool(
    "get_ai_skill",
    "One AI skill's prompt (the version in force for the agency; skill_id from list_ai_skills).",
    { agency_id: z.uuid(), skill_id: z.uuid() },
    async ({ agency_id, skill_id }) => {
      const s = await skillIn(agency_id, skill_id);
      const full = await ctx.as((tx) => getSkill(tx, skill_id));
      return { id: s.id, slug: s.slug, title: s.title, version: s.version, agencyVersion: s.overridden, systemPrompt: full?.systemPrompt ?? "" };
    },
    { readOnly: true },
  );

  tool(
    "update_ai_skill",
    "Save a new version of an AI skill's prompt for the agency (20 to 400,000 characters; the whole prompt). Old versions stay, so earlier jobs can be reproduced. People with the AI skills permission. Returns the new version's id.",
    { agency_id: z.uuid(), skill_id: z.uuid(), system_prompt: z.string().min(20).max(400_000) },
    async ({ agency_id, skill_id, system_prompt }) => {
      await skillIn(agency_id, skill_id);
      return { id: await ctx.as((tx) => editSkillPrompt(tx, agency_id, skill_id, system_prompt)) };
    },
  );

  // ── Selling client accounts (Agency → Plans & features; docs/HIERARCHY.md "SaaS mode") ──
  tool(
    "list_client_billing",
    "Each client account's billing state: paused (its own people can't open it), why, and a pause already scheduled after a failed client-plan payment; plus the grace days and the products in the agency's own workspaces that sell client plans. Agency members.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const [subs, saas] = await Promise.all([ctx.as((tx) => listSubAccounts(tx, agency_id)), ctx.as((tx) => saasOverview(tx, agency_id))]);
      const now = Date.now();
      return {
        graceDays: saas.graceDays,
        clients: subs
          .filter((s) => s.kind === "client")
          .map((s) => {
            const paused = s.billingPausedAt !== null && new Date(s.billingPausedAt).getTime() <= now;
            return { id: s.id, name: s.name, paused, reason: s.billingPauseReason ?? null, pausesAt: !paused && s.billingPausedAt ? iso(s.billingPausedAt) : null, paidByPlanSubscription: !!s.billingSubscriptionId };
          }),
        planProducts: saas.products.map((p) => ({ id: p.id, name: p.name, workspace: p.sub_account_name, plan: p.plan_name, billing: p.billing, status: p.status, liveAccounts: p.live_accounts })),
        url: page(agency_id, "features"),
      };
    },
    { readOnly: true },
  );

  tool(
    "set_client_grace_days",
    "How many days (0 to 60) a client account keeps working after its client-plan payment fails, before it's paused. People who manage client plans.",
    { agency_id: z.uuid(), days: z.number().int().min(0).max(60) },
    async ({ agency_id, days }) => {
      await member(agency_id);
      await ctx.as((tx) => setClientGraceDays(tx, agency_id, days));
      return { graceDays: days };
    },
  );

  tool(
    "set_client_paused",
    "Pause a client account by hand (paused true: its own people lose access straight away; the agency's team keeps it) or bring it back (false). People who manage client plans. Ask the user first.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), paused: z.boolean() },
    async ({ agency_id, sub_account_id, paused }) => {
      const s = await client(agency_id, sub_account_id);
      if (s.kind !== "client") throw new UserFacingError("Only client accounts can be paused, not the agency's own workspaces.");
      await ctx.as((tx) => setClientPaused(tx, sub_account_id, paused));
      return { id: sub_account_id, paused };
    },
  );

  tool(
    "get_client_plan_payment_link",
    "Paying for an existing client account (instead of creating a new one): without product_id, the account's plan, the plan subscription paying for it and the agency's client plan products on sale; with product_id, the signed checkout link (valid 30 days) that, once paid, moves this account to that product's plan. No new account is created and nobody is invited. Refused when the account already has a live plan subscription. People who manage client plans.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), product_id: z.uuid().optional() },
    async ({ agency_id, sub_account_id, product_id }) => {
      const s = await client(agency_id, sub_account_id);
      if (s.kind !== "client") throw new UserFacingError("Only client accounts pay for client plans, not the agency's own workspaces.");
      if (!product_id) {
        const o = await ctx.as((tx) => saasPlanOptions(tx, sub_account_id));
        return { planName: o.planName, subscription: o.subscription, products: o.products.map((p) => ({ id: p.productId, name: p.name, plan: p.planName, price: p.price })) };
      }
      const url = await ctx.as((tx) => saasPlanPaymentLink(tx, sub_account_id, product_id, ctx.origin));
      return { url, validDays: 30 };
    },
    { readOnly: true },
  );

  // ── Plan & usage (Agency → Plan & usage) ──
  tool(
    "list_client_email_usage",
    "Built-in email (Amazon SES) per client account for this month or month (YYYY-MM): sent, delivered, bounced, complaints, opens and clicks, its monthly limit, and whether sending was paused automatically (bounces or complaints). Agency members.",
    { agency_id: z.uuid(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() },
    async ({ agency_id, month }) => {
      await member(agency_id);
      const start = month ? new Date(`${month}-01T00:00:00.000Z`) : undefined;
      const rows = await ctx.as((tx) => emailUsageByAccount(tx, { agencyId: agency_id }, start));
      return {
        accounts: rows.map((r) => ({ id: r.subAccountId, name: r.name, sent: r.sent, delivered: r.delivered, bounced: r.bounced, complained: r.complained, opened: r.opened, clicked: r.clicked, monthlyLimit: r.monthlyCap ?? null, sendingPaused: r.pausedAt ? { since: iso(r.pausedAt), reason: r.pauseReason } : null })),
        url: page(agency_id, "usage"),
      };
    },
    { readOnly: true },
  );

  tool(
    "set_client_email_limit",
    "A client account's monthly limit on built-in email (a whole number, or null for no limit). People who manage client plans.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), monthly_limit: z.number().int().positive().max(10_000_000).nullable() },
    async ({ agency_id, sub_account_id, monthly_limit }) => {
      await client(agency_id, sub_account_id);
      await ctx.as((tx) => setEmailMonthlyCap(tx, sub_account_id, monthly_limit));
      return { id: sub_account_id, monthlyLimit: monthly_limit };
    },
  );

  tool(
    "resume_client_email",
    "Resume built-in email for a client account after it was paused automatically (too many bounces or complaints). Fix the cause first. The agency's team only. Ask the user first.",
    { agency_id: z.uuid(), sub_account_id: z.uuid() },
    async ({ agency_id, sub_account_id }) => {
      await client(agency_id, sub_account_id);
      await ctx.as((tx) => resumeEmailSending(tx, sub_account_id));
      return { ok: true };
    },
  );

  const billingOwner = (agencyId: string) => owner(agencyId, "Only agency owners can see or change the agency's billing.");

  tool(
    "get_agency_billing",
    "The agency's ASR plan subscription (plan, status, renews or ends on, a downgrade waiting for the next renewal, free trial end), its billing details for GST invoices, and ASR's invoices to it. Agency owners.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await billingOwner(agency_id);
      const [sub, profile, invoices] = await ctx.as(async (tx) => [await getAgencySubscription(tx, agency_id), await getAgencyBillingProfile(tx, agency_id), await listAgencyInvoices(tx, agency_id, 24)] as const);
      return {
        subscription: sub ? { plan: sub.plan, status: sub.status, periodEnd: iso(sub.currentPeriodEnd), pendingPlan: sub.pendingPlan, trialEndsAt: iso(sub.trialEndsAt), payUrl: sub.payUrl } : null,
        billingDetails: profile,
        invoices: invoices.map((i) => ({ id: i.id, number: i.number, issuedAt: iso(i.issuedAt), plan: i.plan, total: i.total, currency: i.currency, url: page(agency_id, `usage/invoices/${i.id}`) })),
        url: page(agency_id, "usage"),
      };
    },
    { readOnly: true },
  );

  tool(
    "save_agency_billing_details",
    "The agency's billing details for ASR's GST invoices: business name, GSTIN (if registered; the state then comes from it and the address is needed) or the state code (two digits, e.g. 29), and the registered address. Applies to the next invoices. Agency owners.",
    { agency_id: z.uuid(), legal_name: z.string().min(1).max(200), gstin: z.string().max(15).nullable().default(null), state_code: z.string().max(2).nullable().default(null), address: z.string().max(500).nullable().default(null) },
    async ({ agency_id, legal_name, gstin, state_code, address }) => {
      await billingOwner(agency_id);
      await ctx.as((tx) => saveAgencyBillingProfile(tx, agency_id, { legalName: legal_name, gstin: gstin ?? "", stateCode: state_code ?? "", address: address ?? "" }));
      return { billingDetails: await ctx.as((tx) => getAgencyBillingProfile(tx, agency_id)) };
    },
  );

  tool(
    "change_agency_plan",
    `Switch the agency's ASR plan while subscribed (${PAID_PLANS.join(" or ")}): an upgrade applies now and the difference is charged; a downgrade from the next renewal (choosing the current plan again undoes a waiting downgrade). Subscribing the first time is done in the app. Agency owners. Ask the user first: it changes live billing.`,
    { agency_id: z.uuid(), plan: z.enum(PAID_PLANS) },
    async ({ agency_id, plan }) => {
      await billingOwner(agency_id);
      const when = await ctx.as((tx) => changeAgencyPlan(tx, ctx.service, agency_id, plan));
      return { plan, applies: when };
    },
  );

  tool(
    "cancel_agency_plan",
    "Cancel the agency's ASR plan subscription: it stays until the end of the paid period, then drops to Free. Agency owners. Ask the user first: it changes live billing.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await billingOwner(agency_id);
      await ctx.as((tx) => cancelAgencySubscription(tx, agency_id));
      return { ok: true, note: "Cancellation requested. The plan stays until the end of the paid period." };
    },
    { destructive: true },
  );

  // ── White-label app domain and the form mailbox checker (Agency → Settings) ──
  const domainOwner = (agencyId: string) => owner(agencyId, "Only agency owners can change these settings.");
  const domainView = (agencyId: string, branding: Record<string, unknown> | null | undefined) => {
    const d = agencyAppDomain(branding);
    return { domain: d ? { hostname: d.hostname, status: d.status, detail: d.detail, dnsRecords: d.records } : null, url: page(agencyId, "settings") };
  };

  tool(
    "set_app_domain",
    "Run the whole app on the agency's own domain (e.g. app.youragency.com: its own sign-in page, and invitations link there). Replaces any earlier one. Returns the DNS record(s) to add; then check_app_domain. Agency owners.",
    { agency_id: z.uuid(), hostname: z.string().min(3).max(253) },
    async ({ agency_id, hostname: input }) => {
      const a = await domainOwner(agency_id);
      const previous = agencyAppDomain(a.agency.branding)?.hostname ?? null;
      const hostname = await ctx.as((tx) => setAgencyAppDomain(tx, agency_id, input));
      if (previous && previous !== hostname) await removeDomainFromVercel(previous);
      const check = await addDomainToVercel(hostname);
      if (check) await ctx.as((tx) => setAgencyAppDomainStatus(tx, agency_id, hostname, check));
      purgeAppDomainBrands();
      return domainView(agency_id, (await member(agency_id)).agency.branding);
    },
  );

  tool(
    "check_app_domain",
    "The agency's app domain and whether it's live: checks its DNS and certificate with the host now (status pending, active or error, with the DNS records still needed). Agency owners.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      const a = await domainOwner(agency_id);
      const d = agencyAppDomain(a.agency.branding);
      if (!d) return domainView(agency_id, a.agency.branding);
      const check = await checkDomainOnVercel(d.hostname);
      if (!check) return { ...domainView(agency_id, a.agency.branding), note: "Automatic checks aren't set up yet. The domain works once ASR adds it on the hosting side and its DNS record is in place." };
      await ctx.as((tx) => setAgencyAppDomainStatus(tx, agency_id, d.hostname, check));
      purgeAppDomainBrands();
      return domainView(agency_id, (await member(agency_id)).agency.branding);
    },
  );

  tool(
    "remove_app_domain",
    "Stop running the app on the agency's own domain (the app's normal address keeps working). Agency owners. Ask the user first.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await domainOwner(agency_id);
      const removed = await ctx.as((tx) => removeAgencyAppDomain(tx, agency_id));
      purgeAppDomainBrands();
      if (removed) await removeDomainFromVercel(removed);
      return { ok: true, removed };
    },
    { destructive: true },
  );

  tool(
    "get_mailbox_checker",
    "The agency's paid mailbox checker for form leads (ZeroBounce or NeverBounce): the provider, whether a key is saved (never the key) and whether it's on. Agency members.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const c = await ctx.as((tx) => getMailboxChecker(tx, agency_id));
      return { checker: c ? { provider: c.provider, keySaved: !!c.keyHint, enabled: c.enabled } : null, providers: MAILBOX_PROVIDERS, url: page(agency_id, "settings") };
    },
    { readOnly: true },
  );

  tool(
    "set_mailbox_checker",
    "Choose the mailbox checker provider and switch it on or off (forms that use lead validation then check each address with it, in the subaccounts chosen with set_lead_check_accounts). The API key itself is saved in the app (Agency → Settings). Agency owners and admins.",
    { agency_id: z.uuid(), provider: z.enum(MAILBOX_PROVIDERS), enabled: z.boolean() },
    async ({ agency_id, provider: p, enabled }) => {
      await member(agency_id);
      await ctx.as((tx) => saveMailboxChecker(tx, agency_id, { provider: p, enabled }));
      const c = await ctx.as((tx) => getMailboxChecker(tx, agency_id));
      return { checker: c ? { provider: c.provider, keySaved: !!c.keyHint, enabled: c.enabled } : null };
    },
  );

  const phoneChecker = async (agencyId: string) => {
    const c = await ctx.as((tx) => getPhoneChecker(tx, agencyId));
    return c
      ? { provider: c.provider, accountSaved: true, enabled: c.enabled, blockNonFixedVoip: c.blockNonFixedVoip, blockFixedVoip: c.blockFixedVoip, blockLandline: c.blockLandline }
      : null;
  };

  tool(
    "get_phone_checker",
    "The agency's paid phone checker for form leads (Twilio Lookup line type): whether a Twilio account is saved (never the Account SID or Auth Token), whether it's on, and which numbers it blocks. Agency owners and admins; null when nothing is saved.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      return { checker: await phoneChecker(agency_id), url: page(agency_id, "settings") };
    },
    { readOnly: true },
  );

  tool(
    "set_phone_checker",
    "Switch the Twilio Lookup phone checker on or off, and choose which numbers forms with lead validation refuse: virtual / burner VoIP (block_non_fixed_voip), fixed VoIP and landlines. Rules left out stay as they are. It runs only in the subaccounts chosen with set_lead_check_accounts. The Twilio account itself is saved in the app (Agency → Settings) first. Agency owners and admins.",
    { agency_id: z.uuid(), enabled: z.boolean(), block_non_fixed_voip: z.boolean().optional(), block_fixed_voip: z.boolean().optional(), block_landline: z.boolean().optional() },
    async ({ agency_id, enabled, ...rules }) => {
      await member(agency_id);
      const now = await phoneChecker(agency_id);
      await ctx.as((tx) =>
        savePhoneChecker(tx, agency_id, {
          enabled,
          blockNonFixedVoip: rules.block_non_fixed_voip ?? now?.blockNonFixedVoip,
          blockFixedVoip: rules.block_fixed_voip ?? now?.blockFixedVoip,
          blockLandline: rules.block_landline ?? now?.blockLandline,
        }),
      );
      return { checker: await phoneChecker(agency_id) };
    },
  );

  tool(
    "test_phone_checker",
    "Look one phone number up with the agency's saved Twilio account (billed to it: one lookup): valid or not, line type, carrier, and whether forms would accept it with the saved rules. Add the country code for numbers outside India. Agency owners and admins.",
    { agency_id: z.uuid(), phone: z.string().min(3).max(40) },
    async ({ agency_id, phone }) => {
      await member(agency_id);
      return testPhoneChecker((fn) => ctx.as(fn), (fn) => ctx.service(fn), agency_id, phone);
    },
  );

  const leadCheckAccounts = async (agencyId: string) => {
    const d = await ctx.as((tx) => getLeadCheckAccounts(tx, agencyId));
    const runs = (check: "email" | "phone", picked: boolean) => !!d[check]?.enabled && (d[check].scope === "all" || picked);
    return {
      email: d.email,
      phone: d.phone,
      accounts: d.accounts.map((a) => ({ sub_account_id: a.id, name: a.name, kind: a.kind, selected: { email: a.email, phone: a.phone }, runs: { email: runs("email", a.email), phone: runs("phone", a.phone) } })),
    };
  };
  // The rows are RLS-hidden without team.manage: say so instead of answering as if nothing were set up.
  const teamManager = async (agencyId: string) => {
    if (!(await member(agencyId)).permissions.includes("team.manage")) throw new UserFacingError("Only agency owners and admins can see or change which subaccounts use the paid checks.");
  };
  const aiCheckManager = async (agencyId: string) => {
    const { permissions } = await member(agencyId);
    if (!permissions.includes("ai_settings.manage") && !permissions.includes("team.manage")) throw new UserFacingError("Only agency owners, admins and people with the AI settings permission can see or change which subaccounts use the AI answer check.");
  };

  tool(
    "get_lead_check_accounts",
    "Which subaccounts use the agency's paid lead checks (email: the mailbox checker, phone: Twilio Lookup). For each check: on or off for the agency and its scope (selected subaccounts or all; null when not set up). For each subaccount: selected (its own switch, used while the scope is selected) and runs (whether its forms with lead validation use the check now). The free checks always run. Agency owners and admins.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await teamManager(agency_id);
      return { ...(await leadCheckAccounts(agency_id)), url: `${page(agency_id, "settings")}#lead-check-accounts` };
    },
    { readOnly: true },
  );

  tool(
    "set_lead_check_accounts",
    "Choose which subaccounts use the agency's paid email and phone checks. accounts switches single subaccounts on or off (they count while the scope is selected); email_scope / phone_scope: selected, or all (every subaccount, new ones too). Anything left out stays as it is. Every check is billed to the agency's own NeverBounce / ZeroBounce or Twilio account, so ask the user before switching more on. Agency owners and admins.",
    {
      agency_id: z.uuid(),
      email_scope: z.enum(LEAD_CHECK_SCOPES).optional(),
      phone_scope: z.enum(LEAD_CHECK_SCOPES).optional(),
      accounts: z.array(z.object({ sub_account_id: z.uuid(), email: z.boolean().optional(), phone: z.boolean().optional() })).max(500).optional(),
    },
    async ({ agency_id, email_scope, phone_scope, accounts }) => {
      await teamManager(agency_id);
      await ctx.as((tx) =>
        saveLeadCheckAccounts(tx, agency_id, {
          emailScope: email_scope,
          phoneScope: phone_scope,
          accounts: (accounts ?? []).map(({ sub_account_id, ...on }) => ({ id: sub_account_id, ...on })),
        }),
      );
      return leadCheckAccounts(agency_id);
    },
  );

  const aiLeadCheck = async (agencyId: string) => {
    const d = await ctx.as((tx) => getAiLeadCheckAccounts(tx, agencyId));
    return { agency_enabled: d.agencyEnabled, scope: d.scope, accounts: d.accounts.map((a) => ({ sub_account_id: a.id, name: a.name, kind: a.kind, selected: a.ai, runs: d.agencyEnabled && (d.scope === "all" || a.ai) })) };
  };

  tool(
    "get_ai_lead_check_accounts",
    "Which subaccounts may use the AI answer check on their forms. agency_enabled: whether the super admin turned it on for the agency. scope: selected subaccounts or all. For each subaccount: selected (its own switch, used while the scope is selected) and runs (whether its forms with the check on are checked now). It runs on the subaccount's own AI key, or the agency's. Agency owners, admins and people with the AI settings permission.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await aiCheckManager(agency_id);
      return { ...(await aiLeadCheck(agency_id)), url: `${page(agency_id, "settings")}#ai-lead-check` };
    },
    { readOnly: true },
  );

  tool(
    "set_ai_lead_check_accounts",
    "Choose which subaccounts may use the AI answer check on their forms. accounts switches single subaccounts on or off (they count while the scope is selected); scope: selected, or all (every subaccount, new ones too). Anything left out stays as it is. Needs the super admin to have turned it on for the agency. Each form still has its own switch (update_form ai_check). Agency owners, admins and people with the AI settings permission.",
    { agency_id: z.uuid(), scope: z.enum(AI_LEAD_CHECK_SCOPES).optional(), accounts: z.array(z.object({ sub_account_id: z.uuid(), on: z.boolean() })).max(500).optional() },
    async ({ agency_id, scope, accounts }) => {
      await aiCheckManager(agency_id);
      await ctx.as((tx) => saveAiLeadCheckAccounts(tx, agency_id, { scope, accounts: (accounts ?? []).map((a) => ({ id: a.sub_account_id, ai: a.on })) }));
      return aiLeadCheck(agency_id);
    },
  );

  // ── Agency roles (Agency → Roles; docs/HIERARCHY.md) ──
  const agencyRole = async (agencyId: string, roleId: string) => {
    await member(agencyId);
    const roles = await ctx.as((tx) => listRoles(tx, agencyId));
    const role = roles.find((r) => r.id === roleId);
    if (!role) throw new UserFacingError("No role with that id in this agency (list_agency_roles shows them).");
    return { role, roles };
  };
  const custom = (role: { isSystem: boolean }) => {
    if (role.isSystem) throw new UserFacingError("That's a system role: change its permissions with update_agency_role (for your agency only) or clone it with create_agency_role.");
  };

  tool(
    "list_agency_roles",
    "The agency's roles: built-in (system) and its own custom roles, at agency level (agency staff) or client-account level, each with its permission keys (for a system role the agency changed, its own version), how many people hold it, and (client roles) whether it's copied into every client account (pushDefault). A changed system role has edited true, defaultPermissions (what reset_agency_role restores) and newDefaults (built-in keys an update added since the change that this agency's version doesn't have; add them or dismiss them with update_agency_role).",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const roles = await ctx.as((tx) => listRoles(tx, agency_id));
      return {
        roles: roles.map((r) => ({
          id: r.id,
          name: r.name,
          level: r.level,
          system: r.isSystem,
          dataScope: r.dataScope,
          pushDefault: r.pushDefault,
          members: r.members,
          permissions: r.permissions,
          ...(r.isSystem ? { edited: r.edited, ...(r.edited ? { defaultPermissions: r.defaultPermissions, newDefaults: r.newDefaults } : {}) } : {}),
        })),
        url: page(agency_id, "roles"),
      };
    },
    { readOnly: true },
  );

  tool(
    "create_agency_role",
    "Make a custom agency role by cloning another (clone_from: a role id from list_agency_roles); it has the same level and keys, then change it with update_agency_role. People who manage the team. Returns its id.",
    { agency_id: z.uuid(), name: z.string().min(1).max(60), clone_from: z.uuid() },
    async ({ agency_id, name, clone_from }) => {
      await agencyRole(agency_id, clone_from);
      return { id: await ctx.as((tx) => createRole(tx, agency_id, name, clone_from)) };
    },
  );

  tool(
    "update_agency_role",
    "Set a role's full list of permission keys (keys it gains are switched on, keys left out off; you can only give keys you hold) and / or rename it (custom roles only). Applies at once to everyone holding it. For a system role (Agency owner, Account admin, …) this saves the agency's own version of it, for this agency only; reset_agency_role goes back to the built-in keys, and the Agency owner role always keeps sub_accounts.view and team.manage. dismiss_new true (system roles) marks the newDefaults list_agency_roles shows as seen without adding them. People who manage the team, for roles at or below their own.",
    {
      agency_id: z.uuid(),
      role_id: z.uuid(),
      name: z.string().min(1).max(60).optional(),
      permissions: z.array(z.string().min(1).max(80)).max(500).optional(),
      dismiss_new: z.boolean().optional(),
    },
    async ({ agency_id, role_id, name, permissions, dismiss_new }) => {
      const { role } = await agencyRole(agency_id, role_id);
      if (role.isSystem) {
        if (name !== undefined && name !== role.name) throw new UserFacingError("System roles keep their name. Clone one with create_agency_role to name your own.");
        if (permissions || dismiss_new) await ctx.as((tx) => saveSystemRole(tx, agency_id, role_id, { permissions: permissions ?? role.permissions, dismissNew: dismiss_new ?? false }));
        const now = (await agencyRole(agency_id, role_id)).role;
        return { id: now.id, name: now.name, edited: now.edited, permissions: now.permissions, newDefaults: now.newDefaults };
      }
      await ctx.as(async (tx) => {
        if (name !== undefined && name !== role.name) await renameRole(tx, role_id, name);
        if (permissions) {
          const want = new Set(permissions);
          for (const k of want) if (!role.permissions.includes(k)) await setRolePermission(tx, role_id, k, true);
          for (const k of role.permissions) if (!want.has(k)) await setRolePermission(tx, role_id, k, false);
        }
      });
      const now = (await agencyRole(agency_id, role_id)).role;
      return { id: now.id, name: now.name, permissions: now.permissions };
    },
  );

  tool(
    "reset_agency_role",
    "Reset to default: a system role the agency changed goes back to its built-in permission keys for this agency (and gets later updates to them again). Applies at once to everyone holding it. People who manage the team. Ask the user first.",
    { agency_id: z.uuid(), role_id: z.uuid() },
    async ({ agency_id, role_id }) => {
      const { role } = await agencyRole(agency_id, role_id);
      if (!role.isSystem) throw new UserFacingError("Only system roles have a default. Change a custom role with update_agency_role.");
      await ctx.as((tx) => resetSystemRole(tx, agency_id, role_id));
      const now = (await agencyRole(agency_id, role_id)).role;
      return { id: now.id, name: now.name, edited: now.edited, permissions: now.permissions };
    },
  );

  tool(
    "delete_agency_role",
    "Delete one of the agency's custom roles. People holding it (and pending invitations) move to replacement_role_id, a role of the same level, needed while anyone holds it. People who manage the team. Ask the user first.",
    { agency_id: z.uuid(), role_id: z.uuid(), replacement_role_id: z.uuid().optional() },
    async ({ agency_id, role_id, replacement_role_id }) => {
      const { role, roles } = await agencyRole(agency_id, role_id);
      custom(role);
      if (replacement_role_id) {
        const r = roles.find((x) => x.id === replacement_role_id);
        if (!r || r.id === role_id || r.level !== role.level) throw new UserFacingError("Pick a replacement role of the same level from list_agency_roles.");
      } else if (role.members > 0) throw new UserFacingError("People hold this role: pass replacement_role_id.");
      await ctx.as((tx) => deleteRole(tx, role_id, replacement_role_id ?? null));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "set_agency_role_default",
    "Copy one of the agency's custom client-account roles into every client account (new ones too; their admins can adjust their copy), or stop adding it to new ones (on false; existing copies stay). overwrite true also resets copies accounts already changed. Ask the user first.",
    { agency_id: z.uuid(), role_id: z.uuid(), on: z.boolean(), overwrite: z.boolean().default(false) },
    async ({ agency_id, role_id, on, overwrite }) => {
      const { role } = await agencyRole(agency_id, role_id);
      custom(role);
      if (role.level !== "sub_account") throw new UserFacingError("Only client-account roles can be copied into client accounts.");
      return ctx.as((tx) => setRoleDefault(tx, role_id, on, overwrite));
    },
  );

  // ── Staff access (Agency → Team → Client accounts) ──
  tool(
    "list_agency_staff_access",
    "Which client accounts each agency team member works in: an agency-wide role (every client account) or the accounts they're assigned to, each with its role. Agency members.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      return { people: await ctx.as((tx) => listAgencyStaffAccess(tx, agency_id)), url: page(agency_id, "team") };
    },
    { readOnly: true },
  );

  tool(
    "set_staff_access",
    "Set where an agency team member works: agency_wide_role_id (an agency-level role from list_agency_roles: every client account; null: only assigned accounts) and / or assigned (per client account a role id, or null to take them off it). Pass only what changes. People who manage the team, not for themselves.",
    {
      agency_id: z.uuid(),
      user_id: z.uuid(),
      agency_wide_role_id: z.uuid().nullable().optional(),
      assigned: z.array(z.object({ sub_account_id: z.uuid(), role_id: z.uuid().nullable() })).max(500).optional(),
    },
    async ({ agency_id, user_id, agency_wide_role_id, assigned }) => {
      await member(agency_id);
      if (user_id === ctx.userId) throw new UserFacingError("You can't change your own access.");
      const subs = new Set((await ctx.as((tx) => listSubAccounts(tx, agency_id))).map((s) => s.id));
      for (const a of assigned ?? []) if (!subs.has(a.sub_account_id)) throw new UserFacingError("That client account isn't in this agency (list_agency_clients shows them).");
      await ctx.as(async (tx) => {
        for (const a of assigned ?? []) await assignStaff(tx, agency_id, user_id, a.sub_account_id, a.role_id);
        if (agency_wide_role_id !== undefined) await setAgencyWide(tx, agency_id, user_id, agency_wide_role_id);
      });
      return (await ctx.as((tx) => listAgencyStaffAccess(tx, agency_id))).find((p) => p.userId === user_id) ?? { userId: user_id };
    },
  );

  // ── Agency invitations (Agency → Team) ──
  const teamOwner = (agencyId: string) => owner(agencyId, "Only agency owners can manage the agency team.");
  const sendInvite = async (to: string, link: string, accountName: string | null, agency: { name: string; branding?: Record<string, unknown> | null }) => {
    try {
      return !!(await sendPlatformEmail(invitationEmail({ to, link, agencyName: agency.name, accountName, invitedBy: null, validDays: INVITE_VALID_DAYS, brand: agencyEmailBrand(agency.name, agency.branding) })));
    } catch (error) {
      console.error("invite email failed", error);
      return false;
    }
  };
  const agencyInvite = async (agencyId: string, invitationId: string) => {
    await teamOwner(agencyId);
    const inv = (await ctx.as((tx) => listPendingInvitations(tx, { agencyId }))).find((i) => i.id === invitationId);
    if (!inv) throw new UserFacingError("No pending agency invitation with that id (list_agency_invitations shows them).");
    return inv;
  };

  tool(
    "invite_agency_member",
    "Add someone to the agency's team by email and phone (both required). They're on it straight away with nothing to accept, and get an email about signing in (status active; an existing account is used when the email has one; whatsappSignIn: linked, taken by another account, or unconfirmed). Role staff (an admin: works in every client account) or owner (also manages the agency, team and billing). For staff, role_id gives another agency role instead of Agency admin (Agency manager, Agency staff or one of the agency's own roles, from list_agency_roles): they work in every client account with it and see only the agency sections it includes. If their account can't be made just now, status is invited and a link comes back for them to accept. Agency owners; plan seat limits apply.",
    { agency_id: z.uuid(), email: z.email(), phone: z.string().max(40).describe(phoneArg), name: z.string().max(100).optional().describe("Their name, for a new account"), role: z.enum(["staff", "owner"]).default("staff"), role_id: z.uuid().optional().describe("Staff only: an agency role from list_agency_roles (not Agency owner)") },
    async ({ agency_id, email, phone, name, role, role_id }) => {
      const a = await teamOwner(agency_id);
      if (role === "owner" && role_id) throw new UserFacingError("role_id is for staff; owners get Agency owner.");
      const { token } = await ctx.as((tx) => inviteToAgency(tx, { agencyId: agency_id, userId: ctx.userId }, { email, phone, role, roleId: role_id ?? null }));
      const added = await addToTeam(ctx, { token, email, phone, name, agency: a.agency, accountName: null, addedBy: null });
      return { added: email, role, ...(role_id ? { roleId: role_id } : {}), ...added };
    },
  );

  tool(
    "list_agency_invitations",
    "Invitations to the agency's team not accepted yet: email, phone, role (owner or staff), roleName (the agency role picked, custom roles included), when sent, when the link expires. Agency owners.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await teamOwner(agency_id);
      const rows = await ctx.as((tx) => listPendingInvitations(tx, { agencyId: agency_id }));
      return rows.map((r) => ({ id: r.id, email: r.email, phone: r.phone, role: r.agencyRole, roleName: r.roleName, sentAt: iso(r.createdAt), expiresAt: iso(r.expiresAt), expired: r.expired }));
    },
    { readOnly: true },
  );

  tool(
    "resend_agency_invitation",
    "Give a pending agency invitation a fresh link (the old one stops working) and email it again; email false only makes the new link. Agency owners.",
    { agency_id: z.uuid(), invitation_id: z.uuid(), email: z.boolean().default(true) },
    async ({ agency_id, invitation_id, email }) => {
      await agencyInvite(agency_id, invitation_id);
      const { token, invite } = await ctx.as(async (tx) => {
        const invite = await invitationForResend(tx, invitation_id);
        return { invite, token: await renewInvitation(tx, invitation_id) };
      });
      const link = `${agencyAppOrigin(invite.agency.branding) ?? ctx.origin}/invite/${token}`;
      const emailed = email ? await sendInvite(invite.email, link, invite.accountName, invite.agency) : false;
      return { email: invite.email, emailed, link, expiresInDays: INVITE_VALID_DAYS };
    },
  );

  tool(
    "revoke_agency_invitation",
    "Cancel a pending agency invitation; its link stops working. Agency owners.",
    { agency_id: z.uuid(), invitation_id: z.uuid() },
    async ({ agency_id, invitation_id }) => {
      await agencyInvite(agency_id, invitation_id);
      await ctx.as((tx) => revokeInvitation(tx, invitation_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Meta Ads with the agency's connection (Agency → Meta Ads) ──
  tool(
    "list_agency_meta_ad_accounts",
    "The Meta ad accounts the agency's own Meta connection can see (id act_…, name, currency, business, active), to link to client accounts with link_client_meta_ad_account. Agency owners and roles with \"Connect Meta and link ad accounts\".",
    { agency_id: z.uuid(), refresh: z.boolean().default(false) },
    async ({ agency_id, refresh }) => {
      await agencyMeta(agency_id);
      const accounts = await ctx.as(async (tx) => {
        const c = await agencyMetaClient(tx, agency_id);
        if (!c) throw new UserFacingError("Connect the agency's Meta token first (in the app: Agency → Meta Ads).");
        return listAdAccounts(c, refresh);
      });
      return { accounts, url: page(agency_id, "meta-ads") };
    },
    { readOnly: true },
  );

  tool(
    "link_client_meta_ad_account",
    "Link an ad account the agency's Meta connection can see (list_agency_meta_ad_accounts) to a client account, read with the agency's connection. Agency owners and roles with \"Connect Meta and link ad accounts\".",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), ad_account_id: z.string().min(1).max(40).describe("act_… or the digits") },
    async ({ agency_id, sub_account_id, ad_account_id }) => {
      await agencyMeta(agency_id);
      await client(agency_id, sub_account_id);
      const id = await ctx.as(async (tx) => linkVisibleMetaAdAccount(tx, { agencyId: agency_id, subAccountId: sub_account_id, userId: ctx.userId }, { adAccountId: ad_account_id, source: "agency" }, await agencyMetaClient(tx, agency_id)));
      return { id };
    },
  );

  tool(
    "unlink_client_meta_ad_account",
    "Unlink an ad account from a client account (ad_account_id: act_… as list_meta_clients shows; its launch records stay). Agency owners and roles with \"Connect Meta and link ad accounts\". Ask the user first.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), ad_account_id: z.string().min(1).max(40) },
    async ({ agency_id, sub_account_id, ad_account_id }) => {
      await agencyMeta(agency_id);
      await client(agency_id, sub_account_id);
      const act = ad_account_id.startsWith("act_") ? ad_account_id : `act_${ad_account_id}`;
      await ctx.as(async (tx) => {
        const row = (await listMetaAdAccounts(tx, sub_account_id)).find((a) => a.adAccountId === act || a.id === ad_account_id);
        if (!row) throw new UserFacingError("That ad account isn't linked to this client account (list_meta_clients shows them).");
        await removeMetaAdAccount(tx, sub_account_id, row.id);
      });
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "disconnect_agency_meta",
    "Remove the agency's own Meta connection (system user token or Facebook Login). Ad accounts linked with it stop showing results until it's connected again in the app. Agency owners and roles with \"Connect Meta and link ad accounts\". Ask the user first.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agencyMeta(agency_id);
      await ctx.as((tx) => removeMetaConnection(tx, agency_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "disconnect_client_meta",
    "Remove a client account's own Meta connection (the client's Facebook Login or token) and unlink the ad accounts read with it; nothing changes in Meta. How the agency takes over an account it manages: link the agency's ad accounts afterwards with link_client_meta_ad_account. Agency owners and roles with \"Connect Meta and link ad accounts\". Ask the user first.",
    { agency_id: z.uuid(), sub_account_id: z.uuid() },
    async ({ agency_id, sub_account_id }) => {
      await agencyMeta(agency_id);
      await client(agency_id, sub_account_id);
      await ctx.as((tx) => removeClientMetaToken(tx, sub_account_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── The agency's support for its clients (Agency → Tickets; docs/SUPPORT.md) ──
  tool(
    "get_agency_support_settings",
    "How the agency supports its client accounts: client tickets on (agency) or off, where they're emailed (null: the agency's owners), whether client accounts get the help chat (on the agency's own AI key), and which accounts get it.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const [settings, accounts] = await Promise.all([ctx.as((tx) => getAgencySupportSettings(tx, agency_id)), ctx.as((tx) => listClientChatAccounts(tx, agency_id))]);
      return { ...settings, chatAccounts: accounts, url: page(agency_id, "help/clients") };
    },
    { readOnly: true },
  );

  tool(
    "update_agency_support_settings",
    "Change how the agency supports its client accounts: client_support agency (clients raise tickets with the agency) or off, support_email (where client tickets are emailed; null: the owners), client_chat (the help chat in client accounts, on the agency's own AI key, which must be saved first), and chat_sub_account_ids (exactly which client accounts get the chat). Pass only what changes. People who manage white-label settings.",
    {
      agency_id: z.uuid(),
      client_support: z.enum(["agency", "off"]).optional(),
      support_email: z.email().max(254).nullable().optional(),
      client_chat: z.boolean().optional(),
      chat_sub_account_ids: z.array(z.uuid()).max(2000).optional(),
    },
    async ({ agency_id, client_support, support_email, client_chat, chat_sub_account_ids }) => {
      await member(agency_id);
      await ctx.as(async (tx) => {
        const now = await getAgencySupportSettings(tx, agency_id);
        if (client_support !== undefined || support_email !== undefined || client_chat !== undefined) {
          await saveAgencySupportSettings(tx, agency_id, { clientSupport: client_support ?? now.clientSupport, supportEmail: support_email === undefined ? now.supportEmail : support_email, clientChat: client_chat ?? now.clientChat });
        }
        if (chat_sub_account_ids) await setClientChatAccounts(tx, agency_id, chat_sub_account_ids);
      });
      return ctx.as((tx) => getAgencySupportSettings(tx, agency_id));
    },
  );

  tool(
    "ask_asr_about_ticket",
    "From a client's ticket on the agency's desk (list_support_inbox with agency_id): ask ASR support about it. Opens a new ticket with ASR about that client account, quoting the client's ticket. Agency team. Ask the user first.",
    { agency_id: z.uuid(), ticket_id: z.uuid(), question: z.string().min(1).max(10_000) },
    async ({ agency_id, ticket_id, question }) => {
      await member(agency_id);
      const id = await ctx.as(async (tx) => {
        const found = await getSupportThread(tx, ticket_id);
        if (!found || found.thread.desk !== "agency" || found.thread.agencyId !== agency_id) throw new UserFacingError("That ticket doesn't exist.");
        const { thread, messages } = found;
        const first = messages.find((m) => m.authorKind === "customer")?.body ?? "";
        const body = `${question.trim()}\n\n--- From ${thread.subAccountName ?? "a client account"}'s ticket #${thread.number} ---\n${thread.subject}\n\n${first}`.slice(0, 20_000);
        return (await openSupportTicket(tx, { agencyId: agency_id, subAccountId: thread.subAccountId, subject: `Client ticket #${thread.number}: ${thread.subject}`.slice(0, 200), body, channel: "mcp" })).id;
      });
      return { id, url: page(agency_id, `help/tickets/${id}`) };
    },
  );
}
