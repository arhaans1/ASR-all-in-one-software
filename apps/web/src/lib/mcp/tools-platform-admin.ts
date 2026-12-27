import "server-only";
import {
  adminCreateAgency,
  AI_PROVIDER_KEYS,
  archiveAgency,
  clearPlatformSupportAi,
  getMyProfile,
  getPlatformSupportAi,
  getPlatformTaxProfile,
  INVITE_VALID_DAYS,
  invitationEmail,
  inviteToAgency,
  isPlatformAdmin,
  isPlatformOwner,
  listAllAgencies,
  listAllAgencyInvoices,
  markSupportNotificationsRead,
  mySupportGrants,
  ownerAgencySubAccounts,
  ownerClose,
  ownerOpen,
  parseRevenueRange,
  parseUsageMonth,
  planOf,
  PLAN_KEYS,
  platformAgencyId,
  platformEmailUsage,
  platformRevenue,
  RANGE_PRESETS,
  restoreAgency,
  RESTORE_DAYS,
  savePlatformTaxProfile,
  sendPlatformEmail,
  setAgencyPlan,
  setPlatformSupportAi,
  updateAgency,
  UserFacingError,
  type AiProvider,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * The super admin panel (/admin) as tools: agencies (create with an owner invite, plan, name and branding, delete and
 * restore), the platform owner's visits, ASR's GST details and invoices to agencies, platform revenue, built-in email
 * use per agency, the platform test email and the help chat's AI. Every call runs as the person (RLS and the app.*
 * functions check super admin or owner again); these checks only give a clear message first.
 */
export function platformAdminTools(tool: ToolFn, ctx: McpCtx) {
  async function admin() {
    if (!(await ctx.as((tx) => isPlatformAdmin(tx)))) throw new UserFacingError("Only super admins can do this.");
  }
  async function owner() {
    if (!(await ctx.as((tx) => isPlatformOwner(tx)))) throw new UserFacingError("Only the platform owner can do this.");
  }
  async function findAgency(agencyId: string) {
    const a = (await ctx.as((tx) => listAllAgencies(tx))).find((x) => x.id === agencyId);
    if (!a) throw new UserFacingError("No agency with that id (list_all_agencies).");
    return a;
  }
  const planArg = z.enum(PLAN_KEYS as [string, ...string[]]);

  tool(
    "get_platform_agency",
    "Super admin only: one agency as the super admin panel shows it: plan and its limits, size, branding, whether it's deleted (restorable for 7 days) or paused by ASR's billing, and built-in emails this month. The platform owner also gets its client accounts and which ones a visit covers now.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await admin();
      const a = await findAgency(agency_id);
      const [isOwner, usage, platformId] = await ctx.as(async (tx) => [await isPlatformOwner(tx), await platformEmailUsage(tx), await platformAgencyId(tx)] as const);
      const clients = isOwner ? await ctx.as((tx) => ownerAgencySubAccounts(tx, agency_id)) : null;
      const deletedAt = a.deletedAt;
      return {
        ...a,
        planDetails: planOf(a.plan),
        platformAgency: platformId === a.id,
        restorableUntil: deletedAt ? new Date(deletedAt.getTime() + RESTORE_DAYS * 86_400_000) : null,
        emailsThisMonth: usage.get(a.id) ?? { sent: 0, bounced: 0, complained: 0 },
        clientAccounts: clients,
        url: `${ctx.origin}/admin/agencies/${a.id}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "create_agency",
    "Super admin only: create an agency and invite its owner (an email with a sign-up link; the link is also returned and works once, for 7 days). You don't join the agency. Ask the user first.",
    {
      name: z.string().trim().min(2).max(100),
      slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60).optional().describe("Its URL name (made from the name when left out)"),
      owner_email: z.email().describe("The new agency owner's email"),
      owner_phone: z.string().max(40).describe("The owner's WhatsApp phone number, with country code (e.g. +919876543210; without one it's read as Indian). They can sign in with a WhatsApp code sent to it once they accept"),
    },
    async ({ name, slug, owner_email, owner_phone }) => {
      await admin();
      const email = owner_email.trim().toLowerCase();
      const { agencyId, token } = await ctx.as(async (tx) => {
        const agencyId = await adminCreateAgency(tx, { name, slug });
        const invite = await inviteToAgency(tx, { agencyId, userId: ctx.userId }, { email, phone: owner_phone, role: "owner" });
        return { agencyId, token: invite.token };
      });
      const link = `${ctx.origin}/invite/${token}`;
      const sent = await sendPlatformEmail(invitationEmail({ to: email, link, agencyName: name, accountName: null, invitedBy: "ASR Media Pro", validDays: INVITE_VALID_DAYS })).catch(() => null);
      return { agencyId, inviteLink: link, invitationEmailed: Boolean(sent), message: sent ? `Invitation emailed to ${email}.` : "Agency created. Platform email isn't working, so send the link to its owner yourself." };
    },
  );

  tool(
    "set_agency_plan",
    `Super admin only: move an agency to another plan (${PLAN_KEYS.join(", ")}). Its limits change at once; this doesn't charge it (that's the agency's own billing).`,
    { agency_id: z.uuid(), plan: planArg },
    async ({ agency_id, plan }) => {
      await admin();
      await findAgency(agency_id);
      await ctx.as((tx) => setAgencyPlan(tx, agency_id, plan));
      return { agencyId: agency_id, plan, limits: planOf(plan) };
    },
  );

  tool(
    "admin_update_agency",
    "Super admin only: an agency's name and branding (logo https link, brand colour like #2563eb; empty string clears). Its URL name never changes. Fields left out keep their current value.",
    {
      agency_id: z.uuid(),
      name: z.string().trim().min(2).max(100).optional(),
      logo_url: z.union([z.literal(""), z.url()]).optional(),
      primary_color: z.union([z.literal(""), z.string().regex(/^#[0-9a-fA-F]{6}$/)]).optional(),
    },
    async ({ agency_id, name, logo_url, primary_color }) => {
      await admin();
      const a = await findAgency(agency_id);
      const next = { name: name ?? a.name, logoUrl: logo_url ?? a.branding.logoUrl ?? "", primaryColor: primary_color ?? a.branding.primaryColor ?? "" };
      await ctx.as((tx) => updateAgency(tx, agency_id, next));
      return { agencyId: agency_id, ...next };
    },
  );

  tool(
    "delete_agency",
    `Super admin only: delete (archive) an agency and with it every client account. confirm_name must be the agency's name, exactly. It can be restored for ${RESTORE_DAYS} days (restore_agency), then it's removed for good. Ask the user first.`,
    { agency_id: z.uuid(), confirm_name: z.string().min(1).max(100) },
    async ({ agency_id, confirm_name }) => {
      await admin();
      await findAgency(agency_id);
      await ctx.as((tx) => archiveAgency(tx, agency_id, confirm_name));
      return { agencyId: agency_id, deleted: true, restorableUntil: new Date(Date.now() + RESTORE_DAYS * 86_400_000) };
    },
    { destructive: true },
  );

  tool(
    "restore_agency",
    `Super admin only: bring back an agency deleted in the last ${RESTORE_DAYS} days.`,
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await admin();
      await ctx.as((tx) => restoreAgency(tx, agency_id));
      return { agencyId: agency_id, restored: true };
    },
  );

  tool(
    "list_owner_visits",
    "Super admin: your open support access now: agencies' support grants to you and, for the platform owner, visits (kind owner_visit, 4 hours each) with when each ends.",
    {},
    async () => {
      await admin();
      const rows = await ctx.as((tx) => mySupportGrants(tx));
      return { visits: rows.map((g) => ({ id: g.id, kind: g.kind, agencyId: g.agency_id, agencyName: g.agency_name, subAccountId: g.sub_account_id, subAccountName: g.sub_account_name, reason: g.reason, expiresAt: g.expires_at })) };
    },
    { readOnly: true },
  );

  tool(
    "open_agency_as_owner",
    "Platform owner only: open an agency (or one of its client accounts, sub_account_id) for 4 hours without a support grant, to help or check something. The visit is logged with you as the actor and the agency can see it. While it lasts, the other tools work on that agency or client account. Say why (reason); ask the user first.",
    { agency_id: z.uuid(), sub_account_id: z.uuid().optional().describe("Only this client account (default: the whole agency)"), reason: z.string().max(500).optional() },
    async ({ agency_id, sub_account_id, reason }) => {
      await owner();
      const id = await ctx.as((tx) => ownerOpen(tx, agency_id, sub_account_id ?? null, reason));
      return { visitId: id, expiresAt: new Date(Date.now() + 4 * 3_600_000), url: sub_account_id ? `${ctx.origin}/s/${sub_account_id}` : `${ctx.origin}/agency/${agency_id}` };
    },
  );

  tool(
    "close_owner_visit",
    "Platform owner only: end one of your visits early (list_owner_visits).",
    { visit_id: z.uuid() },
    async ({ visit_id }) => {
      await owner();
      await ctx.as((tx) => ownerClose(tx, visit_id));
      return { visitId: visit_id, closed: true };
    },
  );

  tool(
    "get_platform_gst",
    "Platform owner only: ASR's GST details for its invoices to agencies (GSTIN, legal name, address, HSN/SAC, rate, invoice prefix).",
    {},
    async () => {
      await owner();
      return ctx.as((tx) => getPlatformTaxProfile(tx));
    },
    { readOnly: true },
  );

  tool(
    "save_platform_gst",
    "Platform owner only: save ASR's GST details for invoices to agencies. Fields left out keep their current value.",
    {
      gstin: z.string().max(15).optional(),
      legal_name: z.string().max(200).optional(),
      address: z.string().max(1000).optional(),
      hsn_sac: z.string().max(10).optional(),
      gst_rate: z.number().min(0).max(28).optional(),
      invoice_prefix: z.string().max(10).optional(),
    },
    async (args) => {
      await owner();
      return ctx.as(async (tx) => {
        const cur = await getPlatformTaxProfile(tx);
        await savePlatformTaxProfile(tx, {
          gstin: args.gstin ?? cur.gstin ?? "",
          legalName: args.legal_name ?? cur.legalName ?? "",
          address: args.address ?? cur.address ?? "",
          hsnSac: args.hsn_sac ?? cur.hsnSac ?? "",
          gstRate: args.gst_rate ?? cur.gstRate ?? 18,
          invoicePrefix: args.invoice_prefix ?? cur.invoicePrefix ?? "ASR",
        });
        return getPlatformTaxProfile(tx);
      });
    },
  );

  tool(
    "list_agency_invoices",
    "Platform owner only: every GST invoice ASR has issued to agencies, newest first (for GST returns). Amounts in paise.",
    { limit: z.number().int().min(1).max(2000).optional() },
    async ({ limit }) => {
      await owner();
      const rows = await ctx.as((tx) => listAllAgencyInvoices(tx, limit ?? 500));
      return { invoices: rows.map((r) => ({ ...r, url: `${ctx.origin}/admin/gst/${r.id}` })), amountsIn: "paise" };
    },
    { readOnly: true },
  );

  tool(
    "get_platform_revenue",
    `Platform owner only: ASR's own income from agencies (super admin › Revenue): new agencies, billing revenue from ASR's GST invoices, MRR from paid plans, trials, failing and cancelled plans, renewals, expected revenue and GST collected. Range: a preset (${Object.keys(RANGE_PRESETS).join(", ")}; default 30d) or from + to (YYYY-MM-DD, India time). Amounts in paise.`,
    {
      range: z.enum(Object.keys(RANGE_PRESETS) as [keyof typeof RANGE_PRESETS]).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    },
    async ({ range, from, to }) => {
      await owner();
      if ((from && !to) || (to && !from)) throw new UserFacingError("Give both from and to, or a range.");
      const r = parseRevenueRange(range ? { range } : from && to ? { from, to } : {});
      const report = await ctx.as((tx) => platformRevenue(tx, r));
      return { ...report, amountsIn: "paise", url: `${ctx.origin}/admin/revenue` };
    },
    { readOnly: true },
  );

  tool(
    "get_platform_email_usage",
    "Super admin only: built-in emails per agency in a month (sent, bounced, complaints), busiest first.",
    { month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe("YYYY-MM (default: this month)") },
    async ({ month }) => {
      await admin();
      const start = parseUsageMonth(month);
      const [usage, agencies] = await ctx.as(async (tx) => [await platformEmailUsage(tx, start), await listAllAgencies(tx)] as const);
      const names = new Map(agencies.map((a) => [a.id, a.name]));
      const rows = [...usage].map(([agencyId, u]) => ({ agencyId, agencyName: names.get(agencyId) ?? null, ...u })).sort((a, b) => b.sent - a.sent);
      return { month: start.toISOString().slice(0, 7), agencies: rows, total: rows.reduce((s, r) => s + r.sent, 0) };
    },
    { readOnly: true },
  );

  tool(
    "send_platform_test_email",
    "Super admin only: check platform email (invitations, sign-in emails) by sending a test to your own address.",
    {},
    async () => {
      await admin();
      const me = await ctx.as((tx) => getMyProfile(tx, ctx.userId));
      if (!me?.email) throw new UserFacingError("Your account has no email address.");
      const id = await sendPlatformEmail({
        to: me.email,
        subject: "Test email from ASR Media Pro",
        text: `This is a test of platform email (invitations), sent from the MCP connector.\n\nApp address: ${ctx.origin}`,
      }).catch((error: Error) => {
        throw new UserFacingError(error.message.slice(0, 300));
      });
      if (!id) throw new UserFacingError("Platform email isn't set up: RESEND_API_KEY is missing on the server.");
      return { sentTo: me.email };
    },
  );

  tool(
    "get_support_ai",
    "Super admin only: the AI behind agencies' help chat on ASR's desk: provider, model and the key's last 4 characters (never the key).",
    {},
    async () => {
      await admin();
      return { ai: await ctx.as((tx) => getPlatformSupportAi(tx)) };
    },
    { readOnly: true },
  );

  tool(
    "set_support_ai",
    `Platform owner or admin: the AI for agencies' help chat on ASR's desk. provider: ${AI_PROVIDER_KEYS.join(", ")}. Without api_key, only the model changes (same provider). The key is stored encrypted and never shown again.`,
    { provider: z.enum(AI_PROVIDER_KEYS as [string, ...string[]]), model: z.string().max(100).default(""), api_key: z.string().max(500).optional() },
    async ({ provider, model, api_key }) => {
      await admin();
      await ctx.as((tx) => setPlatformSupportAi(tx, { provider: provider as AiProvider, model, apiKey: api_key }));
      return { ai: await ctx.as((tx) => getPlatformSupportAi(tx)) };
    },
  );

  tool(
    "clear_support_ai",
    "Platform owner or admin: remove the help chat's AI key (the help chat then answers from the help articles only). Ask the user first.",
    {},
    async () => {
      await admin();
      await ctx.as((tx) => clearPlatformSupportAi(tx));
      return { removed: true };
    },
    { destructive: true },
  );

  tool(
    "mark_support_notifications_read",
    "Support staff: mark your support notifications (new tickets, replies, assignments) as read.",
    {},
    async () => {
      await ctx.as((tx) => markSupportNotificationsRead(tx));
      return { ok: true };
    },
  );
}
