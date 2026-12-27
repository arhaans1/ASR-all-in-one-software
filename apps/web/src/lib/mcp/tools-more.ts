import "server-only";
import {
  dateRangeQuery,
  adsFunnel,
  metaBreakdown,
  META_BREAKDOWN_SORTS,
  breakdownRowInput,
  chooseMetaView,
  CUSTOM_METRIC_KEY,
  isCustomMetricKey,
  listMetaAdsCustomMetrics,
  metricCatalog,
  needsStageCounts,
  listMetaAdsViews,
  MAX_COLUMNS,
  type MetaBreakdownSort,
  type MetaCrmCounts,
  adsFunnelCrm,
  metaInsightsTotals,
  AdsError,
  agencyAppOrigin,
  agencyEmailBrand,
  canManage,
  createSubAccountRole,
  INVITE_VALID_DAYS,
  invitationEmail,
  inviteToSubAccount,
  listSubAccountRoles,
  MODULE_KEYS,
  saveRole,
  sendPlatformEmail,
  appRoas,
  buildAdsReport,
  appointmentReport,
  pipelineReport,
  stageConversion,
  teamReport,
  customReportParams,
  customReportSchema,
  describeReport,
  getCustomReport,
  listCustomReports,
  setReportPinned,
  runCustomReport,
  saveCustomReport,
  teamShowRate,
  conversationReport,
  emailEvents,
  EMAIL_EVENT_KINDS,
  emailReport,
  attributionReport,
  cancelRate,
  showRate,
  clientReport,
  combineAdsReports,
  configFromAccount,
  createCustomValue,
  enrollByEmail,
  getCourse,
  listCourses,
  listCustomValues,
  listOrders,
  listTransactions,
  PROVIDER_KEYS,
  getOrderDetail,
  transactionFilter,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  type TransactionStatus,
  type TransactionType,
  listProducts,
  listRegistrations,
  listStudents,
  listSubAccountTeam,
  listWebinars,
  metaAppResults,
  listMetaAdAccounts,
  metaAccountClient,
  requireMetaAdAccount,
  type AdsReport,
  selectionFrom,
  updateCustomValue,
  UserFacingError,
  webinarAnalytics,
  listPendingInvitations,
  invitationForResend,
  renewInvitation,
  revokeInvitation,
  removeSubAccountMember,
  portalUrl,
  coursePortalId,
  attachmentFileIds,
  describeLessonDownloads,
  lessonFileInfo,
  setTeamMemberPhone, teamPhones,
} from "@asr/core";
import { z } from "zod";
import { phoneOut } from "./team-phone";
import { emailPortalLink } from "@/lib/portal-link";
import { argDates, rangeArgs } from "./date-args";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { adAccountArg } from "./tools-meta-ads";
import { portalArg, usePortal } from "./tools-portals";

/** Courses, webinars, payments, Meta ads, settings and reports. */
export function moreTools(tool: ToolFn, ctx: McpCtx) {
  // ── Courses ──
  tool("list_courses", "Courses with lesson and student counts, and the community (portalId) each is in. portal_id: only that community's (list_member_portals).", { ...subArg, ...portalArg }, async ({ sub_account_id, portal_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      if (portal_id) await usePortal(tx, a.scope.subAccountId, portal_id);
      return listCourses(tx, a.scope.subAccountId);
    });
  }, { readOnly: true });

  tool("get_course", "A course's modules, lessons and students. Each lesson's downloads lists its web links and Library files (libraryFileId, the file's current name and type, and status: ok, or deleted when the file was deleted from the Library and members no longer see it: replace or remove it with update_lesson).", { ...subArg, course_id: z.uuid() }, async ({ sub_account_id, course_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      const c = await getCourse(tx, a.scope.subAccountId, course_id);
      if (!c) throw new UserFacingError("No course with that id.");
      const info = await lessonFileInfo(tx, a.scope.subAccountId, c.modules.flatMap((m) => m.lessons.flatMap((l) => attachmentFileIds(l.attachments))));
      const modules = c.modules.map((m) => ({ ...m, lessons: m.lessons.map((l) => ({ ...l, downloads: describeLessonDownloads(l.attachments, info) })) }));
      return { ...c, modules, students: await listStudents(tx, course_id) };
    });
  }, { readOnly: true });

  tool("enroll_student", "Give someone access to a course by email (creates the contact if needed). By default they get an email from the account with a sign-in link to the student portal that works for 7 days (send_invite false to skip it). invite.status: sent, blocked (the course is a draft: invite.reason says to publish it), no_access, invalid or failed. send_portal_link sends a fresh link later.", { ...subArg, course_id: z.uuid(), email: z.email(), name: z.string().max(120).optional(), send_invite: z.boolean().default(true) }, async ({ sub_account_id, course_id, email, name, send_invite }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => enrollByEmail(tx, a.scope, course_id, { email, name }));
    const invite = send_invite ? await emailPortalLink(ctx.as, a.scope.subAccountId, email, { courseId: course_id }, { invite: true, origin: ctx.origin }) : null;
    const sub = a.scope.subAccountId;
    const link = invite?.portalUrl ?? (await ctx.as(async (tx) => portalUrl(tx, (await coursePortalId(tx, sub, course_id)) ?? sub, ctx.origin)));
    return { ok: true, invite, portalUrl: link };
  });

  // ── Webinars ──
  tool("list_webinars", "Webinars (evergreen and live) with registration counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listWebinars(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool("get_webinar_analytics", "A webinar's funnel (registered, attended, stayed, clicked the offer, bought) and sessions.", { ...subArg, webinar_id: z.uuid() }, async ({ sub_account_id, webinar_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => webinarAnalytics(tx, a.scope.subAccountId, webinar_id));
  }, { readOnly: true });

  tool("list_webinar_registrations", "Who registered for a webinar and whether they attended.", { ...subArg, webinar_id: z.uuid() }, async ({ sub_account_id, webinar_id }) => {
    await ctx.account(sub_account_id);
    return ctx.as((tx) => listRegistrations(tx, webinar_id));
  }, { readOnly: true });

  // ── Payments ──
  tool("list_products", "Products with prices and checkout links.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const { links } = await ctx.audience(a.scope.subAccountId);
    return (await ctx.as((tx) => listProducts(tx, a.scope.subAccountId))).map((p) => ({ ...p, checkoutUrl: `${links}/pay/${p.id}` }));
  }, { readOnly: true });

  tool("list_orders", "Recent orders (paid and pending), optionally for one contact. quantity is how many of the product the buyer chose (amount is the total).", { ...subArg, contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(500).default(50) }, async ({ sub_account_id, contact_id, limit }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listOrders(tx, a.scope.subAccountId, { contactId: contact_id, limit }));
  }, { readOnly: true });

  tool(
    "list_transactions",
    "Payments → Transactions: every sale, subscription or instalment payment, refund and failed payment, newest first, the whole history in pages. " +
      "Unpaid checkouts are left out unless status is pending. Amounts are in minor units (paise); a refund's amount is money going back. " +
      "q searches the buyer's name, email or phone, the product and payment / refund ids; from / to are days (YYYY-MM-DD) in the account's time zone, both included. " +
      "totals add up the matching ones per currency (collected: payments that went through, before refunds). Open one with get_order (order_id).",
    {
      ...subArg,
      q: z.string().max(200).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      type: z.enum(Object.keys(TRANSACTION_TYPES) as [TransactionType, ...TransactionType[]]).optional(),
      status: z.enum(Object.keys(TRANSACTION_STATUSES) as [TransactionStatus, ...TransactionStatus[]]).optional(),
      product_id: z.uuid().optional(),
      gateway: z.enum(PROVIDER_KEYS as unknown as [string, ...string[]]).optional(),
      page: z.number().int().min(1).default(1),
      page_size: z.number().int().min(1).max(200).default(50),
    },
    async ({ sub_account_id, q, from, to, type, status, product_id, gateway, page, page_size }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments");
      const filter = transactionFilter.parse({ q: q?.trim() || undefined, from, to, type, status, productId: product_id, provider: gateway });
      const r = await ctx.as((tx) =>
        listTransactions(tx, a.scope.subAccountId, filter, { limit: page_size, offset: (page - 1) * page_size, timeZone: a.subAccount.timezone || "Asia/Kolkata" }),
      );
      return { ...r, page, pageSize: page_size, pages: Math.max(1, Math.ceil(r.total / page_size)) };
    },
    { readOnly: true },
  );

  tool(
    "get_order",
    "One order with its refunds (and their credit notes), GST invoice, the subscription it was charged on and its upsells / downsells. Refund it with refund_order.",
    { ...subArg, order_id: z.uuid() },
    async ({ sub_account_id, order_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments");
      const d = await ctx.as((tx) => getOrderDetail(tx, a.scope.subAccountId, order_id));
      if (!d) throw new UserFacingError("Order not found in this client account.");
      return { ...d, url: `${ctx.origin}/s/${a.scope.subAccountId}/payments/transactions/${order_id}` };
    },
    { readOnly: true },
  );

  // ── Meta ads (read-only) ──
  tool(
    "get_meta_ads_report",
    "Facebook/Instagram ad results: spend, results, cost per result, ROAS, by day and campaign, plus the app's own leads, sales and revenue for the same dates (app; amounts in minor units) with ROAS from real orders. " +
      "adsToRevenue is every objective side by side whatever the account's result setting: spend, leads (the app's, and Meta's reported), appointments booked and showed, paid orders, revenue and won deals (minor units), each also counted from Meta ads by touch (first or last), with cost per lead, cost per booking, CAC and true ROAS in one currency. " +
      "With several linked ad accounts, leave out ad_account_id for all of them added up (one group per currency: spend in different currencies isn't summed; campaigns name their account), or pass one (list_meta_ad_accounts). since and until (YYYY-MM-DD, both) replace range.",
    {
      ...subArg,
      ...adAccountArg,
      range: z.enum(["today", "yesterday", "this_week", "last_7d", "last_14d", "this_month", "last_month", "last_30d", "last_90d", "last_365d", "maximum"]).default("last_7d"),
      since: z.iso.date().optional(),
      until: z.iso.date().optional(),
      touch: z.enum(["first", "last"]).default("first").describe("Attribution for \"from Meta ads\": the first ad click the tracker saw, or the latest."),
    },
    async ({ sub_account_id, ad_account_id, range, since, until, touch }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const selection = since && until ? selectionFrom({ since, until }) : selectionFrom({ range });
      // Tokens and the app's numbers are read in the transaction; Meta is called after it ends.
      const { accounts, clients, app, crm, stored } = await ctx.as(async (tx) => {
        const all = await listMetaAdAccounts(tx, sub);
        const accounts = ad_account_id ? [requireMetaAdAccount(all, ad_account_id)] : all;
        if (!accounts.length) throw new UserFacingError("No Meta ad account is linked to this client account yet.");
        const sources = [...new Set(accounts.map((x) => x.source))];
        const clients = new Map(await Promise.all(sources.map(async (s) => [s, await metaAccountClient(tx, sub, s)] as const)));
        const [app, crm, stored] = await Promise.all([metaAppResults(tx, sub, selection), adsFunnelCrm(tx, sub, selection, touch), metaInsightsTotals(tx, sub, selection, accounts.map((x) => x.adAccountId))]);
        return { accounts, clients, app, crm, stored };
      });
      const errors: { adAccountId: string; error: string }[] = [];
      const reports = (
        await Promise.all(
          accounts.map(async (x) => {
            const client = clients.get(x.source);
            if (!client) return void errors.push({ adAccountId: x.adAccountId, error: "Meta isn't connected for this ad account." });
            try {
              return await buildAdsReport(client, configFromAccount(x), selection, a.level === "user" ? "client" : "team");
            } catch (e) {
              if (!(e instanceof AdsError)) throw e;
              errors.push({ adAccountId: x.adAccountId, error: e.message });
            }
          }),
        )
      ).filter((r): r is AdsReport => !!r);
      if (!reports.length) throw new UserFacingError(errors.map((e) => `${e.adAccountId}: ${e.error}`).join(" ") || "Meta returned nothing.");
      const groups = combineAdsReports(reports).map((g) => ({
        currency: g.currency,
        adAccounts: g.accounts,
        account: g.report.account,
        range: g.report.range,
        resultType: g.report.resultType,
        totals: g.report.totals,
        previous: g.report.previous,
        daily: g.report.daily,
        campaigns: g.report.campaigns,
      }));
      // The app's orders are compared with the spend in the same currency (else the biggest spender's).
      const main = groups.find((g) => g.currency === app.currency.toUpperCase()) ?? groups[0]!;
      return {
        ...(groups.length === 1 ? groups[0] : { currencies: groups }),
        ...(errors.length ? { errors } : {}),
        // The app's own numbers for the same dates (amounts in minor units, e.g. paise), and ROAS from them.
        app: { ...app, comparedWith: main.currency, roasFromAds: appRoas(app.revenueFromAds, main.totals.spend, app.currency, main.currency), roasAll: appRoas(app.revenue, main.totals.spend, app.currency, main.currency) },
        // Spend just read from Meta; Meta's reported leads and purchases from the stored daily numbers.
        adsToRevenue: adsFunnel(
          crm,
          groups.map((g) => {
            const s = stored.groups.find((x) => x.currency.toUpperCase() === g.currency.toUpperCase());
            return { currency: g.currency, impressions: 0, clicks: 0, linkClicks: 0, metaLeads: 0, metaPurchases: 0, metaPurchaseValue: 0, ...s, spend: g.totals.spend ?? 0 };
          }),
        ),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_meta_ads_breakdown",
    "Meta ad performance per campaign, ad set, ad or creative (level), from Meta's numbers the app saves every hour, joined with the CRM: each row's spend, impressions, reach (daily reach added up), clicks, CTR, " +
      "unique outbound CTR, CPM and Meta's leads next to the CRM leads, appointments booked and showed, sales, revenue and won deals that came from that ad by touch (first or last), with CPL, cost per booking, CAC and true ROAS. " +
      "CRM results are matched by the ad's ids in their tracking (utm_campaign_id / utm_id, utm_adset_id, utm_ad_id), else by a name only one campaign, ad set or ad has; the rest are counted in unmatched. " +
      "campaign_id / adset_id narrow to one campaign or ad set (drill down: campaigns, then adset with campaign_id, then ad with adset_id). level creative adds each ad's thumbnail, text and video watch rates " +
      "(3-second views ÷ impressions; 25/50/75/100% and ThruPlay ÷ 3-second views). Spend and costs are in each row's currency; revenue and won values in crmCurrency (major units); totals are per currency, never added across. " +
      "since and until (YYYY-MM-DD, both) replace range.",
    {
      ...subArg,
      ...adAccountArg,
      level: z.enum(["campaign", "adset", "ad", "creative"]).default("campaign"),
      status: z.enum(["active", "all"]).default("all").describe("active: only what's running now (an ad's effective status ACTIVE; a campaign or ad set with an active ad)."),
      sort_by: z
        .union([z.enum(Object.keys(META_BREAKDOWN_SORTS) as [MetaBreakdownSort, ...MetaBreakdownSort[]]), z.string().regex(CUSTOM_METRIC_KEY)])
        .default("spend")
        .describe("Any metric id from list_meta_ads_metrics, or a custom metric's key (cm_…, list_meta_ads_custom_metrics). Costs (CPL, CPC, CPM, cost per booking, CAC…) and custom metrics marked lowerIsBetter sort cheapest first; everything else biggest first."),
      view: z.string().regex(/^[a-z0-9_-]{1,40}$/i).optional().describe("A preset key or saved view id (list_meta_ads_views): each row also gets that view's table columns as metrics (value and formatted)."),
      columns: z
        .array(z.union([z.enum(Object.keys(META_BREAKDOWN_SORTS) as [string, ...string[]]), z.string().regex(CUSTOM_METRIC_KEY)]))
        .max(MAX_COLUMNS)
        .optional()
        .describe("Metric ids (or custom metrics' cm_… keys) for each row's metrics instead of a view's columns."),
      touch: z.enum(["first", "last"]).default("first"),
      range: z.enum(["today", "yesterday", "this_week", "last_7d", "last_14d", "this_month", "last_month", "last_30d", "last_90d", "last_365d", "maximum"]).default("last_30d"),
      since: z.iso.date().optional(),
      until: z.iso.date().optional(),
      campaign_id: z.string().regex(/^[0-9]{1,40}$/).optional(),
      adset_id: z.string().regex(/^[0-9]{1,40}$/).optional(),
      search: z.string().max(100).optional().describe("Part of a name or id."),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ sub_account_id, ad_account_id, level, status, sort_by, view, columns, touch, range, since, until, campaign_id, adset_id, search, limit }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const selection = since && until ? selectionFrom({ since, until }) : selectionFrom({ range });
      const b = await ctx.as(async (tx) => {
        const all = await listMetaAdAccounts(tx, sub);
        const accounts = ad_account_id ? [requireMetaAdAccount(all, ad_account_id)] : all;
        if (!accounts.length) throw new UserFacingError("No Meta ad account is linked to this client account yet.");
        // The person's custom metrics (RLS: the team's and their own), for cm_… columns and sorts.
        const custom = await listMetaAdsCustomMetrics(tx, sub);
        const catalog = metricCatalog(custom);
        const unknown = [sort_by, ...(columns ?? [])].find((id) => isCustomMetricKey(id) && !catalog.get(id));
        if (unknown) throw new UserFacingError(`There's no custom metric ${unknown} here (call list_meta_ads_custom_metrics).`);
        const wanted = columns ?? (view ? chooseMetaView(await listMetaAdsViews(tx, sub), { view }).layout.columns : null);
        const metrics = wanted ? catalog.shown(wanted, MAX_COLUMNS) : null;
        const breakdown = await metaBreakdown(tx, sub, {
          since: selection.since,
          until: selection.until,
          level,
          model: touch,
          status,
          sort: sort_by,
          campaignId: campaign_id,
          adsetId: adset_id,
          q: search,
          adAccountIds: accounts.map((x) => x.adAccountId),
          limit,
          custom,
          stages: needsStageCounts([sort_by, ...(metrics ?? [])], custom),
        });
        return { ...breakdown, metrics, catalog };
      });
      // The chosen columns per row, from the same catalog as the dashboard (null when a value can't be worked out).
      const rowMetrics = (r: (typeof b.rows)[number]) => {
        if (!b.metrics) return undefined;
        const input = breakdownRowInput(r, b.crmCurrency.toUpperCase());
        return Object.fromEntries(
          b.metrics.map((id) => {
            const value = b.catalog.value(id, input);
            return [id, { label: b.catalog.get(id)?.label ?? id, value, formatted: b.catalog.format(id, value, { currency: r.currency, crmCurrency: b.crmCurrency }) }];
          }),
        );
      };
      const crm = ({ stages: _stages, ...c }: MetaCrmCounts) => ({
        ...c,
        revenue: c.revenue / 100,
        wonValue: c.wonValue / 100,
        newDealValue: c.newDealValue / 100,
        openValue: c.openValue / 100,
        lostValue: c.lostValue / 100,
      });
      const q = new URLSearchParams({ level });
      if (selection.preset === "custom") q.set("since", selection.since), q.set("until", selection.until);
      else q.set("range", selection.preset);
      if (campaign_id) q.set("campaign", campaign_id);
      if (adset_id) q.set("adset", adset_id);
      if (touch !== "first") q.set("touch", touch);
      if (view) q.set("view", view);
      return {
        level: b.level,
        touch: b.model,
        range: { since: selection.since, until: selection.until },
        crmCurrency: b.crmCurrency,
        campaign: b.campaign,
        adset: b.adset,
        count: b.count,
        totals: b.totals,
        crm: crm(b.crm),
        unmatched: b.unmatched ? crm(b.unmatched) : null,
        rows: b.rows.map((r) => ({ ...r, crm: crm(r.crm), creative: level === "creative" ? r.creative : undefined, metrics: rowMetrics(r) })),
        sortedBy: { id: sort_by, label: b.catalog.get(sort_by)?.label ?? sort_by },
        appUrl: `${ctx.origin}/s/${sub}/meta-ads?${q.toString()}`,
        note: "Revenue and deal values (won, new, open, lost) are in major units (rupees). Daily insights refresh about once an hour.",
      };
    },
    { readOnly: true },
  );

  // ── Settings and reports ──
  tool("list_custom_values", "The business's custom values (facts used as {{custom_values.key}} in pages and messages).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listCustomValues(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool(
    "set_custom_value",
    "Create a custom value, or change one by id (admins).",
    { ...subArg, id: z.uuid().optional(), name: z.string().min(1).max(60), value: z.string().max(5000), folder: z.string().max(40).optional() },
    async ({ sub_account_id, id, name, value, folder }) => {
      const a = await ctx.account(sub_account_id);
      if (id) {
        await ctx.as((tx) => updateCustomValue(tx, a.scope.subAccountId, id, { name, value, folder }));
        return { id };
      }
      return { id: await ctx.as((tx) => createCustomValue(tx, a.scope, { name, value, folder })) };
    },
  );

  tool("list_team", "The client account's team members, their access and whether they have a phone number saved (set_team_member_phone).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const [team, phones] = await ctx.as(async (tx) => [await listSubAccountTeam(tx, a.scope.subAccountId), await teamPhones(tx, a.scope.agencyId, a.scope.subAccountId)] as const);
    return team.map((m) => ({ ...m, ...phoneOut(phones.get(m.userId)) }));
  }, { readOnly: true });

  tool(
    "set_team_member_phone",
    "Add, change or remove (empty) the phone number of someone who works in this client account: the one on their My profile, where notify_team automations send WhatsApp. Admins only, and only for people who don't also work outside your team (they set it themselves on My profile). Ask the user for the number; never guess it.",
    { ...subArg, user_id: z.uuid().describe("From list_account_people or list_team"), phone: z.string().max(30).describe("With the country code, e.g. +91 98765 43210; empty removes it") },
    async ({ sub_account_id, user_id, phone }) => {
      const a = await ctx.account(sub_account_id);
      const saved = await ctx.as((tx) => setTeamMemberPhone(tx, a.scope, user_id, phone));
      return { user_id, phone: saved || null };
    },
  );

  // ── Staff roles (Team → Roles) ──
  tool(
    "list_roles",
    "Roles that can be given in this client account: built in (system), the agency's custom roles, and this account's own role templates, " +
      "each with its permission keys, records setting (data_scope) and how many people hold it here. Use a role id with invite_team_member.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const roles = await ctx.as((tx) => listSubAccountRoles(tx, a.scope.agencyId, a.scope.subAccountId));
      return roles
        .filter((r) => r.level === "sub_account")
        .map((r) => ({ id: r.id, name: r.name, place: r.place, dataScope: r.dataScope, members: r.members, permissions: r.permissions }));
    },
    { readOnly: true },
  );

  tool(
    "create_role",
    "Create a role template in this client account (admins), e.g. \"Sales closer\" with contacts, opportunities and conversations. " +
      "It starts as a copy of clone_from (a role id from list_roles); pass permissions to set its keys exactly (e.g. contacts.view, contacts.edit, opportunities.view; " +
      "a module's other keys need its \"<module>.view\"). It never gets permissions you don't have yourself.",
    {
      ...subArg,
      name: z.string().min(1).max(60),
      clone_from: z.uuid().describe("Role id from list_roles to start from"),
      data_scope: z.enum(["all", "team", "assigned"]).optional().describe("Records holders see; default: the source role's"),
      permissions: z.array(z.string().max(80)).max(500).optional().describe("Full list of permission keys; default: the source role's (those you hold)"),
    },
    async ({ sub_account_id, name, clone_from, data_scope, permissions }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const id = await createSubAccountRole(tx, a.scope.subAccountId, { name, cloneFrom: clone_from, dataScope: data_scope ?? null });
        if (permissions) {
          const created = (await listSubAccountRoles(tx, a.scope.agencyId, a.scope.subAccountId)).find((r) => r.id === id);
          await saveRole(tx, id, { name, dataScope: created?.dataScope ?? data_scope ?? null, permissions });
        }
        const role = (await listSubAccountRoles(tx, a.scope.agencyId, a.scope.subAccountId)).find((r) => r.id === id);
        return { id, name: role?.name ?? name, dataScope: role?.dataScope ?? null, permissions: role?.permissions ?? [] };
      });
    },
  );

  tool(
    "invite_team_member",
    "Invite someone to this client account's team by email and phone, both required (admins). Pass role_id from list_roles: it sets their permissions and records setting; " +
      "modules can add or leave out modules for this person (default: exactly the role's). Emails them an invitation and returns the link too.",
    {
      ...subArg,
      email: z.email(),
      phone: z.string().max(40).describe("Their WhatsApp phone number, with country code (e.g. +919876543210; without one it's read as Indian). They can sign in with a WhatsApp code sent to it once they accept"),
      role_id: z.uuid().describe("Role id from list_roles"),
      data_scope: z.enum(["all", "team", "assigned"]).optional().describe("Default: the role's records setting, else all"),
      modules: z.array(z.enum(MODULE_KEYS)).optional().describe("Modules they can open; default: the role's"),
    },
    async ({ sub_account_id, email, phone, role_id, data_scope, modules }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can invite people to this team.");
      const { token, scope } = await ctx.as(async (tx) => {
        const role = (await listSubAccountRoles(tx, a.scope.agencyId, a.scope.subAccountId)).find((r) => r.id === role_id && r.level === "sub_account");
        if (!role) throw new UserFacingError("Pick a role from list_roles.");
        const dataScope = data_scope ?? role.dataScope ?? "all";
        const inv = await inviteToSubAccount(tx, a.scope, { email, phone, role: "user", roleId: role_id, dataScope, modules });
        return { token: inv.token, scope: dataScope };
      });
      const link = `${agencyAppOrigin(a.agency.branding) ?? ctx.origin}/invite/${token}`;
      let emailed = false;
      try {
        emailed = !!(await sendPlatformEmail(invitationEmail({ to: email.trim().toLowerCase(), link, agencyName: a.agency.name, accountName: a.subAccount.name, invitedBy: null, validDays: INVITE_VALID_DAYS, brand: agencyEmailBrand(a.agency.name, a.agency.branding) })));
      } catch (error) {
        console.error("invite email failed", error);
      }
      return { invited: email, roleId: role_id, dataScope: scope, emailed, link, expiresInDays: INVITE_VALID_DAYS };
    },
  );

  // ── Pending invitations and removing people (Team page) ──
  const pendingInvite = async (a: Awaited<ReturnType<typeof ctx.account>>, invitationId: string) => {
    if (!canManage(a.level)) throw new UserFacingError("Only admins can manage this team.");
    const inv = (await ctx.as((tx) => listPendingInvitations(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }))).find((i) => i.id === invitationId);
    if (!inv) throw new UserFacingError("No pending invitation with that id in this client account. See list_team_invitations.");
    return inv;
  };

  tool(
    "list_team_invitations",
    "Invitations to this client account's team that haven't been accepted yet (admins): email, phone, when sent, when the link expires and whether it already has.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can see this team's invitations.");
      const rows = await ctx.as((tx) => listPendingInvitations(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }));
      return rows.map((r) => ({ id: r.id, email: r.email, phone: r.phone, sentAt: r.createdAt, expiresAt: r.expiresAt, expired: r.expired }));
    },
    { readOnly: true },
  );

  tool(
    "resend_team_invitation",
    "Email a pending invitation again with a fresh link (admins). The old link stops working; the new one is returned too.",
    { ...subArg, invitation_id: z.uuid() },
    async ({ sub_account_id, invitation_id }) => {
      const a = await ctx.account(sub_account_id);
      await pendingInvite(a, invitation_id);
      const { token, invite } = await ctx.as(async (tx) => {
        const invite = await invitationForResend(tx, invitation_id);
        return { invite, token: await renewInvitation(tx, invitation_id) };
      });
      const link = `${agencyAppOrigin(invite.agency.branding) ?? ctx.origin}/invite/${token}`;
      let emailed = false;
      try {
        emailed = !!(await sendPlatformEmail(invitationEmail({ to: invite.email, link, agencyName: invite.agency.name, accountName: invite.accountName, invitedBy: null, validDays: INVITE_VALID_DAYS, brand: agencyEmailBrand(invite.agency.name, invite.agency.branding) })));
      } catch (error) {
        console.error("invite email failed", error);
      }
      return { email: invite.email, emailed, link, expiresInDays: INVITE_VALID_DAYS };
    },
  );

  tool(
    "revoke_team_invitation",
    "Cancel a pending invitation (admins); its link stops working.",
    { ...subArg, invitation_id: z.uuid() },
    async ({ sub_account_id, invitation_id }) => {
      const a = await ctx.account(sub_account_id);
      await pendingInvite(a, invitation_id);
      await ctx.as((tx) => revokeInvitation(tx, invitation_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "remove_team_member",
    "Remove someone from this client account's team (admins). Not yourself, and not the account's only admin. Their contacts, deals and history stay. Ask the user first. Get user_id from list_team.",
    { ...subArg, user_id: z.uuid() },
    async ({ sub_account_id, user_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can manage this team.");
      await ctx.as((tx) => removeSubAccountMember(tx, a.scope.subAccountId, user_id, a.scope.userId));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "get_report",
    "Headline numbers for a client account over 7, 30 or 90 days (or `range`, or `from` and `to`): new leads, deals and value won, bookings, payments, messages, by day.",
    { ...subArg, days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs },
    async ({ sub_account_id, days, range, from, to }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      return ctx.as((tx) => clientReport(tx, a.scope.subAccountId, dates));
    },
    { readOnly: true },
  );

  tool(
    "get_attribution_report",
    "Where a client account's new leads, paid sales and won deals came from (money in rupees) over 7, 30 or 90 days (or `range`, or `from` and `to`), by each contact's first or last tracked touch (UTM source, click id or referrer), grouped by source, source / medium, campaign or ad. Also the deals won, lost and abandoned in the range and the reasons deals were lost.",
    {
      ...subArg,
      days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs,
      model: z.enum(["first", "last"]).default("first").describe("first: the first ad click or campaign visit seen for the contact; last: the latest one (for sales, the visit that bought)"),
      group_by: z.enum(["source", "source_medium", "campaign", "ad"]).default("source"),
    },
    async ({ sub_account_id, days, range, from, to, model, group_by }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => attributionReport(tx, sub, dates, { model, group: group_by }));
      const rupees = (p: number) => Math.round(p) / 100;
      const money = <T extends { revenue?: number; wonValue?: number }>(x: T) => ({
        ...x,
        ...(x.revenue != null ? { revenue: rupees(x.revenue) } : {}),
        ...(x.wonValue != null ? { wonValue: rupees(x.wonValue) } : {}),
      });
      return {
        ...r,
        rows: r.rows.map(money),
        totals: money(r.totals),
        outcomes: { ...r.outcomes, wonValue: rupees(r.outcomes.wonValue) },
        url: `${ctx.origin}/s/${sub}/reporting/attribution?${dateRangeQuery(dates)}&model=${r.model}&by=${r.group}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "get_pipeline_report",
    "How deals move through one of a client account's pipelines over 7, 30 or 90 days (or `range`, or `from` and `to`) (GoHighLevel's stage conversion report): for each stage, the deals that reached it in the range and their value, how many moved on to a later stage or were won (conversion), the average days in the stage, and the open deals there now (money in rupees); plus deals won in the range. Defaults to the first pipeline; the answer lists them all.",
    { ...subArg, pipeline_id: z.uuid().optional(), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs },
    async ({ sub_account_id, pipeline_id, days, range, from, to }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => pipelineReport(tx, sub, dates, pipeline_id));
      if (pipeline_id && r.pipelineId !== pipeline_id) throw new UserFacingError("No pipeline with that id (list_pipelines shows them).");
      return {
        ...r,
        stages: r.stages.map((st) => {
          const c = stageConversion(st);
          return { ...st, conversion: c == null ? null : Math.round(c * 1000) / 1000 };
        }),
        url: `${ctx.origin}/s/${sub}/reporting/pipeline?${dateRangeQuery(dates)}${r.pipelineId ? `&pipeline=${r.pipelineId}` : ""}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "get_appointment_report",
    "A client account's appointments over 7, 30 or 90 days (or `range`, or `from` and `to`) by what happened to them: upcoming, not marked yet (the time passed but nobody marked showed or no-show), showed, no-show and cancelled, with the show rate (showed ÷ showed + no-show) and cancel rate, grouped by calendar, team member or where they were booked from (booking page or the team). Unpaid holds of paid bookings aren't counted.",
    {
      ...subArg,
      days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs,
      date: z.enum(["scheduled", "booked"]).default("scheduled").describe("scheduled: appointments whose time falls in the range (up to the end of today); booked: appointments made in the range"),
      group_by: z.enum(["calendar", "user", "source"]).default("calendar"),
    },
    async ({ sub_account_id, days, range, from, to, date, group_by }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => appointmentReport(tx, sub, dates, { date, group: group_by }));
      const rates = <T extends Parameters<typeof showRate>[0]>(x: T) => {
        const s = showRate(x);
        const c = cancelRate(x);
        return { ...x, showRate: s == null ? null : Math.round(s * 1000) / 1000, cancelRate: c == null ? null : Math.round(c * 1000) / 1000 };
      };
      return {
        ...r,
        rows: r.rows.map(rates),
        totals: rates(r.totals),
        url: `${ctx.origin}/s/${sub}/reporting/appointments?${dateRangeQuery(dates)}&date=${r.date}&by=${r.group}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "run_custom_report",
    "Builds and runs a custom report for a client account (GoHighLevel's custom reports), like Reporting → Custom reports: what to count (`source`: contacts, deals, appointments, payments), `measure` (count; or value for deals and payments, in paise), `group_by` (none, day, week, month; contacts: source, owner, tag; deals: pipeline, stage, status, owner; appointments: calendar, status, assigned; payments: product, provider), optional filters and `days` (7, 30, 90, 365), or `range`, or `from` and `to`. Counted as the connected person (their access applies). Set `save_as` to also save it for the team under that name. Or pass `report_id` to run a saved one.",
    {
      ...subArg,
      report_id: z.string().uuid().optional(),
      source: z.enum(["contacts", "deals", "appointments", "payments"]).optional(),
      measure: z.enum(["count", "value"]).optional(),
      group_by: z.enum(["none", "day", "week", "month", "source", "owner", "tag", "pipeline", "stage", "status", "calendar", "assigned", "product", "provider"]).optional(),
      chart: z.enum(["bar", "table", "number"]).optional(),
      days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).optional(),
      ...rangeArgs,
      filters: z
        .object({
          pipeline_id: z.string().uuid().optional(),
          deal_status: z.enum(["open", "won", "lost", "abandoned"]).optional(),
          calendar_id: z.string().uuid().optional(),
          appointment_status: z.enum(["booked", "completed", "no_show", "cancelled", "pending_payment"]).optional(),
          tag: z.string().max(100).optional(),
          product_id: z.string().uuid().optional(),
        })
        .optional(),
      save_as: z.string().max(120).optional(),
    },
    async ({ sub_account_id, report_id, source, measure, group_by, chart, days, range, from, to, filters, save_as }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const saved = report_id ? await ctx.as((tx) => getCustomReport(tx, sub, report_id)) : null;
      if (report_id && !saved) throw new UserFacingError("No saved report with that id in this account.");
      const definition = saved
        ? saved.definition
        : customReportSchema.parse({
            source: source ?? "contacts",
            measure,
            groupBy: group_by,
            chart,
            days,
            ...(range ? { range } : from || to ? { range: "custom", from, to } : {}),
            filters: filters
              ? Object.fromEntries(
                  Object.entries({ pipelineId: filters.pipeline_id, dealStatus: filters.deal_status, calendarId: filters.calendar_id, appointmentStatus: filters.appointment_status, tag: filters.tag, productId: filters.product_id }).filter(([, v]) => v !== undefined),
                )
              : undefined,
          });
      const r = await ctx.as((tx) => runCustomReport(tx, sub, definition));
      const id = save_as && !saved ? await ctx.as((tx) => saveCustomReport(tx, a.scope, { name: save_as, definition })) : (saved?.id ?? null);
      return {
        title: describeReport(definition),
        money: r.money,
        rows: r.rows,
        total: r.total,
        truncated: r.truncated,
        report_id: id,
        url: id ? `${ctx.origin}/s/${sub}/reporting/custom/${id}` : `${ctx.origin}/s/${sub}/reporting/custom/new?${new URLSearchParams(customReportParams(definition))}`,
      };
    },
  );

  tool(
    "list_custom_reports",
    "The client account's saved custom reports (Reporting → Custom reports): id, name, what each shows and its definition. Run one with run_custom_report and report_id.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const list = await ctx.as((tx) => listCustomReports(tx, sub));
      return { reports: list.map((r) => ({ id: r.id, name: r.name, shows: describeReport(r.definition), definition: r.definition, url: `${ctx.origin}/s/${sub}/reporting/custom/${r.id}` })) };
    },
    { readOnly: true },
  );

  tool(
    "pin_custom_report",
    "Show a saved custom report on your own Dashboard, or take it off (pinned false). Only for the connected person; others pin their own. Returns the report ids now on your dashboard.",
    { ...subArg, report_id: z.uuid(), pinned: z.boolean().default(true) },
    async ({ sub_account_id, report_id, pinned }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "reporting");
      const pinnedIds = await ctx.as((tx) => setReportPinned(tx, a.scope.subAccountId, a.scope.userId, report_id, pinned));
      return { pinned: pinnedIds.includes(report_id), dashboardReports: pinnedIds };
    },
  );

  tool(
    "get_team_report",
    "What each team member of a client account did over 7, 30 or 90 days (or `range`, or `from` and `to`) (GoHighLevel's agent reporting): messages sent, first replies to customers and the median time to them, appointments assigned to them with showed / no-show and the show rate, deals they own won (with value in rupees) or lost, tasks they finished, and open tasks assigned to them that are overdue now. Everyone on the account's team gets a row; people who left are added up as \"Former team members\". Modules the connected person can't see count nothing.",
    { ...subArg, days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs },
    async ({ sub_account_id, days, range, from, to }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => teamReport(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, dates));
      const rate = <T extends Parameters<typeof teamShowRate>[0]>(x: T) => {
        const s = teamShowRate(x);
        return { ...x, showRate: s == null ? null : Math.round(s * 1000) / 1000 };
      };
      return { ...r, rows: r.rows.map(rate), totals: rate(r.totals), url: `${ctx.origin}/s/${sub}/reporting/team?${dateRangeQuery(dates)}` };
    },
    { readOnly: true },
  );

  tool(
    "get_conversation_report",
    "A client account's inbox over 7, 30 or 90 days (or `range`, or `from` and `to`): messages received and sent, conversations, how many of the contact's messages waited for a reply and got one, and the median time to the first reply, grouped by channel (email, WhatsApp, website chat, Facebook, Instagram) or by who sent (team member, AI replies, automations, broadcasts). Internal notes, scheduled and cancelled messages aren't counted.",
    {
      ...subArg,
      days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs,
      group_by: z.enum(["channel", "sender"]).default("channel"),
    },
    async ({ sub_account_id, days, range, from, to, group_by }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => conversationReport(tx, sub, dates, { group: group_by }));
      return { ...r, url: `${ctx.origin}/s/${sub}/reporting/conversations?${dateRangeQuery(dates)}&by=${r.group}` };
    },
    { readOnly: true },
  );
  tool(
    "get_email_report",
    "A client account's emails over 7, 30 or 90 days (or `range`, or `from` and `to`): sent (bounces included), delivered, opened, clicked, bounced, failed (never left) and unsubscribed (put down to the last email before it), grouped by source (team inbox, AI replies, own mailbox, automations, broadcasts and other), by email (subject, with the automation it came from) or by day; plus sent per day. Open and click rates are out of delivered. Emails from the client's own mailbox or mail server aren't tracked.",
    {
      ...subArg,
      days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs,
      group_by: z.enum(["source", "email", "day"]).default("source"),
    },
    async ({ sub_account_id, days, range, from, to, group_by }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) => emailReport(tx, sub, dates, { group: group_by }));
      return { ...r, url: `${ctx.origin}/s/${sub}/reporting/emails?${dateRangeQuery(dates)}&by=${r.group}` };
    },
    { readOnly: true },
  );
  tool(
    "get_email_events",
    "Email events one email at a time, newest first: who it went to, the subject, when it was sent, whether it was delivered, when it was opened and clicked, bounced (with the reason) or failed (with the error). Filter by contact_id, broadcast_id (from list_broadcasts) or workflow_id (an automation), and by event (opened, clicked, bounced, failed or delivered); days 1-365 (default 30). Totals cover every email that matches, not just the ones returned. Needs Conversations. Emails from the client's own mailbox or mail server aren't tracked, so they never show as opened or clicked.",
    {
      ...subArg,
      contact_id: z.uuid().optional(),
      broadcast_id: z.uuid().optional(),
      workflow_id: z.uuid().optional(),
      event: z.enum(EMAIL_EVENT_KINDS).default("any"),
      days: z.number().int().min(1).max(365).default(30),
      limit: z.number().int().min(1).max(500).default(100),
    },
    async ({ sub_account_id, contact_id, broadcast_id, workflow_id, event, days, limit }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "conversations");
      return ctx.as((tx) =>
        emailEvents(tx, a.scope.subAccountId, { contactId: contact_id, broadcastId: broadcast_id, workflowId: workflow_id, event, days, limit }),
      );
    },
    { readOnly: true },
  );
}
