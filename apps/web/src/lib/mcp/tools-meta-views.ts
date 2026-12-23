import "server-only";
import {
  attributionModel,
  checkFormula,
  chooseMetaView,
  createMetaAdsCustomMetric,
  createMetaAdsView,
  CUSTOM_METRIC_KEY,
  customMetricDef,
  deleteMetaAdsCustomMetric,
  formatMetricDef,
  formulaVariable,
  getMetaAdsCustomMetric,
  isCustomMetricKey,
  listMetaAdAccounts,
  listMetaAdsCustomMetrics,
  MAX_CUSTOM_METRICS,
  META_METRIC_FORMATS,
  metaCustomMetricTemplates,
  metaFunnel,
  metaMetricTotals,
  metaStageVariables,
  requireMetaAdAccount,
  selectionFrom,
  updateMetaAdsCustomMetric,
  type MetaAdsCustomMetric,
  type MetaMetricFormat,
  deleteMetaAdsView,
  getMetaAdsView,
  listMetaAdsViews,
  MAX_CARDS,
  MAX_COLUMNS,
  META_METRIC_CATEGORIES,
  META_METRICS,
  metaViewPreset,
  metaViewPresets,
  updateMetaAdsView,
  UserFacingError,
  visibleModules,
  type MetaAdsView,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { adAccountArg } from "./tools-meta-ads";

const metricIds = META_METRICS.map((m) => m.id) as [string, ...string[]];
/** A catalog metric's id, or a custom metric's key (cm_…). */
const metricId = z.union([z.enum(metricIds), z.string().regex(CUSTOM_METRIC_KEY)]);
const metricList = (max: number, what: string) =>
  z.array(metricId).max(max).describe(`${what}, in order: metric ids from list_meta_ads_metrics or custom metrics' cm_… keys (list_meta_ads_custom_metrics), up to ${max}.`);
const formatArg = z.enum(Object.keys(META_METRIC_FORMATS) as [MetaMetricFormat, ...MetaMetricFormat[]]);
const templateKey = z.enum(metaCustomMetricTemplates().map((t) => t.id) as [string, ...string[]]);
const rangeArgs = {
  touch: z.enum(["first", "last"]).default("first"),
  range: z.enum(["today", "yesterday", "this_week", "last_7d", "last_14d", "this_month", "last_month", "last_30d", "last_90d", "last_365d", "maximum"]).default("last_30d"),
  since: z.iso.date().optional(),
  until: z.iso.date().optional(),
};

/** Every cm_… key in these lists must be a custom metric the person sees on the account. */
async function checkCustomIds(tx: UserTx, sub: string, ...lists: (string[] | undefined)[]) {
  const keys = lists.flatMap((l) => l ?? []).filter(isCustomMetricKey);
  if (!keys.length) return;
  const known = new Set((await listMetaAdsCustomMetrics(tx, sub)).map((c) => c.key));
  const missing = keys.find((k) => !known.has(k));
  if (missing) throw new UserFacingError(`There's no custom metric ${missing} here (call list_meta_ads_custom_metrics).`);
}
const presetKey = z.enum(metaViewPresets().map((p) => p.key) as [string, ...string[]]);

/** Adds ids at the end (skipping ones already there) and takes others out, keeping the order. */
function edit(list: string[], add: string[] | undefined, remove: string[] | undefined, max: number): string[] {
  const out = list.filter((id) => !remove?.includes(id));
  for (const id of add ?? []) if (!out.includes(id)) out.push(id);
  return out.slice(0, max);
}

/**
 * Saved Meta Ads views for AI tools (docs/META_ADS.md "Metrics, cards and columns"): the metric catalog, the built-in
 * presets and the account's saved views (KPI cards on the Overview, columns in the Campaigns / Ad sets / Ads tables).
 * Everything runs as the signed-in person (RLS): the Meta Ads module to see and save their own views; shared views
 * (for the account's team) need "Connect and change Meta Ads" to create, change or delete.
 */
export function metaViewTools(tool: ToolFn, ctx: McpCtx) {
  const viewer = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!visibleModules(a.level, a.modules).some((m) => m.key === "meta_ads")) throw new UserFacingError("Meta Ads isn't turned on for you in this client account.");
    return a;
  };
  const url = (sub: string, key: string) => `${ctx.origin}/s/${sub}/meta-ads?view=${encodeURIComponent(key)}`;
  const describe = (sub: string, v: MetaAdsView) => ({
    id: v.id,
    name: v.name,
    shared: v.shared,
    isDefault: v.isDefault,
    pinned: v.pinned,
    cards: v.cards,
    columns: v.columns,
    updatedAt: v.updatedAt,
    appUrl: url(sub, v.id),
  });

  tool(
    "list_meta_ads_metrics",
    "Every metric the Meta Ads dashboard can show as a KPI card or a table column, by category (Delivery, Engagement, Video, Meta conversions, CRM & Revenue, Unit economics): " +
      "id, label, format and what it means. lowerIsBetter marks costs (sorted cheapest first). Use the ids in create_meta_ads_view / update_meta_ads_view, and as variables in custom metrics' formulas " +
      "(the account's own formula metrics: list_meta_ads_custom_metrics).",
    {},
    async () => ({
      categories: (Object.entries(META_METRIC_CATEGORIES) as [keyof typeof META_METRIC_CATEGORIES, string][]).filter(([key]) => key !== "custom").map(([key, label]) => ({
        key,
        label,
        metrics: META_METRICS.filter((m) => m.category === key).map((m) => ({ id: m.id, label: m.label, format: m.format, description: m.description, lowerIsBetter: !!m.lowerIsBetter })),
      })),
      maxCards: MAX_CARDS,
      maxColumns: MAX_COLUMNS,
      presets: metaViewPresets(),
    }),
    { readOnly: true },
  );

  tool(
    "list_meta_ads_views",
    "The Meta Ads dashboard's views in a client account: the built-in presets (Standard, Call funnel / Lead gen, E-commerce / Low-ticket, Creative testing, Executive summary) and the saved ones " +
      "the person sees (shared with the team, or their own), each with its KPI cards and table columns, whether it's pinned (a chip above the dashboard) and which opens by default for this person.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      const views = await ctx.as((tx) => listMetaAdsViews(tx, sub));
      const open = chooseMetaView(views, {});
      return {
        opensByDefault: { kind: open.kind, key: open.key, name: open.name },
        presets: metaViewPresets().map((p) => ({ ...p, appUrl: url(sub, p.key) })),
        views: views.map((v) => describe(sub, v)),
        canShare: a.level === "platform_admin" || a.permissions.includes("meta_ads.manage"),
      };
    },
    { readOnly: true },
  );

  tool(
    "create_meta_ads_view",
    "Save a Meta Ads dashboard view: which KPI cards show at the top of the Overview and which columns the Campaigns / Ad sets / Ads tables have, in order. " +
      "Start from a preset (from_preset) or an existing view (from_view_id) and add or remove metrics, or give cards / columns in full. shared: for the whole team (needs \"Connect and change Meta Ads\"); " +
      "else only for you. is_default: opens when the dashboard is opened (your own default wins over the team's). pinned: shows as a chip above the dashboard.",
    {
      ...subArg,
      name: z.string().trim().min(1).max(60),
      from_preset: presetKey.optional(),
      from_view_id: z.uuid().optional(),
      cards: metricList(MAX_CARDS, "KPI cards").optional(),
      columns: metricList(MAX_COLUMNS, "Table columns").optional(),
      add_cards: z.array(metricId).max(MAX_CARDS).optional(),
      remove_cards: z.array(metricId).max(MAX_CARDS).optional(),
      add_columns: z.array(metricId).max(MAX_COLUMNS).optional(),
      remove_columns: z.array(metricId).max(MAX_COLUMNS).optional(),
      shared: z.boolean().default(false),
      is_default: z.boolean().default(false),
      pinned: z.boolean().default(true),
    },
    async ({ sub_account_id, name, from_preset, from_view_id, cards, columns, add_cards, remove_cards, add_columns, remove_columns, shared, is_default, pinned }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await checkCustomIds(tx, sub, cards, columns, add_cards, add_columns);
        const base = metaViewPreset(from_preset ?? "standard")!;
        let start = { cards: [...base.cards], columns: [...base.columns] };
        if (from_view_id) {
          const v = await getMetaAdsView(tx, sub, from_view_id);
          if (!v) throw new UserFacingError("That view isn't there (call list_meta_ads_views).");
          start = { cards: v.cards, columns: v.columns };
        }
        const layout = {
          cards: edit(cards ?? start.cards, add_cards, remove_cards, MAX_CARDS),
          columns: edit(columns ?? start.columns, add_columns, remove_columns, MAX_COLUMNS),
        };
        const id = await createMetaAdsView(tx, sub, a.scope.userId, { name, ...layout, shared, isDefault: is_default, pinned });
        const view = await getMetaAdsView(tx, sub, id);
        return describe(sub, view!);
      });
    },
  );

  tool(
    "update_meta_ads_view",
    "Change a saved Meta Ads view (view_id from list_meta_ads_views): rename it, replace its KPI cards or columns (cards / columns, in order), add or remove some (add_* go at the end), " +
      "pin or unpin it, or make it (or stop it being) the default. A shared view needs \"Connect and change Meta Ads\"; its sharing can't be changed (save a new one instead).",
    {
      ...subArg,
      view_id: z.uuid(),
      name: z.string().trim().min(1).max(60).optional(),
      cards: metricList(MAX_CARDS, "KPI cards").optional(),
      columns: metricList(MAX_COLUMNS, "Table columns").optional(),
      add_cards: z.array(metricId).max(MAX_CARDS).optional(),
      remove_cards: z.array(metricId).max(MAX_CARDS).optional(),
      add_columns: z.array(metricId).max(MAX_COLUMNS).optional(),
      remove_columns: z.array(metricId).max(MAX_COLUMNS).optional(),
      is_default: z.boolean().optional(),
      pinned: z.boolean().optional(),
    },
    async ({ sub_account_id, view_id, name, cards, columns, add_cards, remove_cards, add_columns, remove_columns, is_default, pinned }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const v = await getMetaAdsView(tx, sub, view_id);
        if (!v) throw new UserFacingError("That view isn't there (call list_meta_ads_views).");
        await checkCustomIds(tx, sub, cards, columns, add_cards, add_columns);
        const cardsChanged = cards !== undefined || !!add_cards?.length || !!remove_cards?.length;
        const columnsChanged = columns !== undefined || !!add_columns?.length || !!remove_columns?.length;
        const updated = await updateMetaAdsView(tx, sub, a.scope.userId, view_id, {
          name,
          cards: cardsChanged ? edit(cards ?? v.cards, add_cards, remove_cards, MAX_CARDS) : undefined,
          columns: columnsChanged ? edit(columns ?? v.columns, add_columns, remove_columns, MAX_COLUMNS) : undefined,
          isDefault: is_default,
          pinned,
        });
        return describe(sub, updated);
      });
    },
  );

  tool(
    "pin_meta_ads_view",
    "Pin a saved Meta Ads view (a chip above the dashboard for one-click switching) or unpin it (pinned false). Shared views need \"Connect and change Meta Ads\".",
    { ...subArg, view_id: z.uuid(), pinned: z.boolean().default(true) },
    async ({ sub_account_id, view_id, pinned }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return describe(sub, await ctx.as((tx) => updateMetaAdsView(tx, sub, a.scope.userId, view_id, { pinned })));
    },
  );

  tool(
    "set_default_meta_ads_view",
    "Choose which view opens on the Meta Ads dashboard: view_id makes that saved view the default (your own view: for you; a shared one: for the team, which needs \"Connect and change Meta Ads\"). " +
      "Without view_id, clears your own default (and with shared true, the team's), so the team's default or Standard opens.",
    { ...subArg, view_id: z.uuid().optional(), shared: z.boolean().default(false).describe("With no view_id: clear the team's default instead of your own.") },
    async ({ sub_account_id, view_id, shared }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (view_id) await updateMetaAdsView(tx, sub, a.scope.userId, view_id, { isDefault: true });
        else {
          const current = (await listMetaAdsViews(tx, sub)).filter((v) => v.isDefault && v.shared === shared);
          for (const v of current) await updateMetaAdsView(tx, sub, a.scope.userId, v.id, { isDefault: false });
        }
        const open = chooseMetaView(await listMetaAdsViews(tx, sub), {});
        return { opensByDefault: { kind: open.kind, key: open.key, name: open.name } };
      });
    },
  );

  tool(
    "delete_meta_ads_view",
    "Delete a saved Meta Ads view (your own, or a shared one with \"Connect and change Meta Ads\"). The built-in presets can't be deleted. Ask the user first.",
    { ...subArg, view_id: z.uuid() },
    async ({ sub_account_id, view_id }) => {
      const a = await viewer(sub_account_id);
      await ctx.as((tx) => deleteMetaAdsView(tx, a.scope.subAccountId, view_id));
      return { deleted: view_id };
    },
    { destructive: true },
  );

  // ── Custom formula metrics (docs/META_ADS.md "Custom metrics") ──
  const canShare = (a: Awaited<ReturnType<typeof viewer>>) => a.level === "platform_admin" || a.permissions.includes("meta_ads.manage");
  const describeMetric = (a: Awaited<ReturnType<typeof viewer>>, c: MetaAdsCustomMetric) => ({
    id: c.id,
    key: c.key,
    name: c.name,
    formula: c.formula,
    format: c.format,
    lowerIsBetter: c.lowerIsBetter,
    description: c.description,
    shared: c.shared,
    canEdit: !c.shared || canShare(a),
    updatedAt: c.updatedAt,
  });
  const metricRef = z.string().trim().min(1).max(60).describe("The custom metric's id or its cm_… key (list_meta_ads_custom_metrics).");
  /** The range, touch and ad accounts for working numbers out. */
  const numbersFor = async (tx: UserTx, sub: string, args: { ad_account_id?: string; range: string; since?: string; until?: string }) => {
    const all = await listMetaAdAccounts(tx, sub);
    const accounts = args.ad_account_id ? [requireMetaAdAccount(all, args.ad_account_id)] : all;
    const selection = args.since && args.until ? selectionFrom({ since: args.since, until: args.until }) : selectionFrom({ range: args.range });
    return { all, accounts, selection };
  };

  tool(
    "list_meta_ads_custom_metrics",
    "The client account's custom formula metrics for the Meta Ads dashboard (the team's shared ones and the person's own): key (cm_…, used as a KPI card, table column, sort or in a view), " +
      "name, formula, format, lowerIsBetter and whether the person can change it. Also the built-in templates (Abandoned carts, Money lost on abandoned carts, Money lost on no-shows, " +
      "Money lost on lost deals, Unconverted pipeline value) and the pipeline-stage variables a formula can use (stage_<8 hex>: deals added in the range that reached the stage; stage_<8 hex>_value: their value).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      const [metrics, stages] = await ctx.as((tx) => Promise.all([listMetaAdsCustomMetrics(tx, sub), metaStageVariables(tx, sub)]));
      return {
        metrics: metrics.map((c) => describeMetric(a, c)),
        templates: metaCustomMetricTemplates(),
        stageVariables: stages,
        formats: META_METRIC_FORMATS,
        maxMetrics: MAX_CUSTOM_METRICS,
        canShare: canShare(a),
        formulaHelp:
          "Use catalog metric ids (list_meta_ads_metrics) and stage variables with + - * / ( ) and numbers. Percent metrics are fractions in a formula (CTR 2% is 0.02) and CRM money is in rupees; " +
          "the result is shown in the metric's format (percent: give a fraction; crm_money: rupees). Dividing by 0, or mixing Meta money and CRM money in different currencies, shows —.",
      };
    },
    { readOnly: true },
  );

  tool(
    "create_meta_ads_custom_metric",
    "Create a custom formula metric for the Meta Ads dashboard: a formula over catalog metric ids and stage variables (e.g. \"(meta_add_to_cart - meta_purchases) * aov\"), or a built-in template (template, " +
      "then change name / formula / format as wanted). shared: for the whole team (needs \"Connect and change Meta Ads\"); else only for you. add_to_view_id with add_as puts it on a saved view " +
      "as a KPI card and/or table column. Returns the metric and its value over the last 30 days.",
    {
      ...subArg,
      template: templateKey.optional().describe("Start from a built-in template (list_meta_ads_custom_metrics)."),
      name: z.string().trim().min(1).max(60).optional(),
      formula: z.string().trim().min(1).max(500).optional(),
      format: formatArg.optional(),
      lower_is_better: z.boolean().optional(),
      description: z.string().trim().max(200).optional(),
      shared: z.boolean().default(false),
      add_to_view_id: z.uuid().optional().describe("A saved view (list_meta_ads_views) to add the metric to."),
      add_as: z.enum(["card", "column", "both"]).default("both"),
    },
    async ({ sub_account_id, template, name, formula, format, lower_is_better, description, shared, add_to_view_id, add_as }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      const t = template ? metaCustomMetricTemplates().find((x) => x.id === template) : undefined;
      const input = {
        name: name ?? t?.name ?? "",
        formula: formula ?? t?.formula ?? "",
        format: format ?? t?.format,
        lowerIsBetter: lower_is_better ?? t?.lowerIsBetter ?? false,
        description: description ?? t?.description ?? "",
        shared,
      };
      if (!input.name || !input.formula) throw new UserFacingError("Give a name and a formula, or a template.");
      return ctx.as(async (tx) => {
        const c = await createMetaAdsCustomMetric(tx, sub, a.scope.userId, input);
        let view: ReturnType<typeof describe> | null = null;
        if (add_to_view_id) {
          const v = await getMetaAdsView(tx, sub, add_to_view_id);
          if (!v) throw new UserFacingError("That view isn't there (call list_meta_ads_views).");
          const updated = await updateMetaAdsView(tx, sub, a.scope.userId, v.id, {
            cards: add_as !== "column" ? edit(v.cards, [c.key], undefined, MAX_CARDS) : undefined,
            columns: add_as !== "card" ? edit(v.columns, [c.key], undefined, MAX_COLUMNS) : undefined,
          });
          view = describe(sub, updated);
        }
        return { metric: describeMetric(a, c), view, appUrl: `${ctx.origin}/s/${sub}/meta-ads?${add_to_view_id ? `view=${add_to_view_id}` : `cards=${c.key}`}` };
      });
    },
  );

  tool(
    "update_meta_ads_custom_metric",
    "Change a custom Meta Ads metric (metric: its id or cm_… key): name, formula, format, lower_is_better or description. Its key stays, so views and dashboards that use it keep it. " +
      "A shared metric needs \"Connect and change Meta Ads\".",
    {
      ...subArg,
      metric: metricRef,
      name: z.string().trim().min(1).max(60).optional(),
      formula: z.string().trim().min(1).max(500).optional(),
      format: formatArg.optional(),
      lower_is_better: z.boolean().optional(),
      description: z.string().trim().max(200).optional(),
    },
    async ({ sub_account_id, metric, name, formula, format, lower_is_better, description }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      const c = await ctx.as((tx) => updateMetaAdsCustomMetric(tx, sub, metric, { name, formula, format, lowerIsBetter: lower_is_better, description }));
      return describeMetric(a, c);
    },
  );

  tool(
    "delete_meta_ads_custom_metric",
    "Delete a custom Meta Ads metric (your own, or a shared one with \"Connect and change Meta Ads\"). Views that showed it simply stop showing it. Ask the user first.",
    { ...subArg, metric: metricRef },
    async ({ sub_account_id, metric }) => {
      const a = await viewer(sub_account_id);
      const c = await ctx.as((tx) => deleteMetaAdsCustomMetric(tx, a.scope.subAccountId, metric));
      return { deleted: { id: c.id, key: c.key, name: c.name } };
    },
    { destructive: true },
  );

  tool(
    "preview_meta_ads_custom_metric",
    "Work a custom metric (metric: id or cm_… key) or an unsaved formula (formula and format) out over the account's totals for a date range and touch: its value, formatted, and the value of each " +
      "variable in the formula, to check it before saving or pinning. Per campaign, ad set or ad: get_meta_ads_breakdown with columns [the cm_… key]. since and until (YYYY-MM-DD, both) replace range.",
    {
      ...subArg,
      ...adAccountArg,
      metric: metricRef.optional(),
      formula: z.string().trim().min(1).max(500).optional(),
      format: formatArg.optional(),
      ...rangeArgs,
    },
    async ({ sub_account_id, ad_account_id, metric, formula, format, touch, range, since, until }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        let def = formula ? { key: "cm_preview00", name: "Preview", formula, format: format ?? "count", lowerIsBetter: false, description: "" } : null;
        if (!def && metric) {
          const c = await getMetaAdsCustomMetric(tx, sub, metric);
          if (!c) throw new UserFacingError("That custom metric isn't there (call list_meta_ads_custom_metrics).");
          def = { ...c, format: format ?? c.format };
        }
        if (!def) throw new UserFacingError("Give a metric (id or key) or a formula.");
        const checked = checkFormula(def.formula);
        if (!checked.ok) throw new UserFacingError(checked.error);
        const { accounts, selection } = await numbersFor(tx, sub, { ad_account_id, range, since, until });
        const m = await metaMetricTotals(tx, sub, { since: selection.since, until: selection.until }, attributionModel(touch), {
          adAccountIds: accounts.map((x) => x.adAccountId),
          stages: checked.vars.some((v) => v.startsWith("stage_")),
        });
        const d = customMetricDef(def);
        const value = d.value(m);
        return {
          name: def.name,
          formula: def.formula,
          format: def.format,
          range: { since: selection.since, until: selection.until },
          touch,
          value,
          formatted: formatMetricDef(d, value, m),
          variables: Object.fromEntries(checked.vars.map((v) => [v, formulaVariable(v, m).value])),
          note: "Variables are as the formula sees them: percentages as fractions, CRM money in rupees.",
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "get_meta_ads_funnel",
    "The full-funnel waterfall for Meta ads: impressions → link clicks → CRM leads from Meta ads in the range (by first or last touch) → of those people: booked → showed → got a deal → each stage of a pipeline " +
      "(a deal reaches a stage once it's been there or further, or won) → won → paid, with each step's rate from the step before and the drop-off (people, and deal value). Also leakage: no-shows, " +
      "lost and open deals (value), and carts Meta saw abandoned. campaign_id / adset_id / ad_id narrow it; pipeline_id picks the pipeline (default: the one most of these leads' deals are in; \"all\": no stages). " +
      "Values are in the CRM currency, major units. since and until (YYYY-MM-DD, both) replace range.",
    {
      ...subArg,
      ...adAccountArg,
      ...rangeArgs,
      campaign_id: z.string().regex(/^[0-9]{1,40}$/).optional(),
      adset_id: z.string().regex(/^[0-9]{1,40}$/).optional(),
      ad_id: z.string().regex(/^[0-9]{1,40}$/).optional(),
      pipeline_id: z.union([z.literal("all"), z.uuid()]).optional(),
    },
    async ({ sub_account_id, ad_account_id, touch, range, since, until, campaign_id, adset_id, ad_id, pipeline_id }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      const { f, selection } = await ctx.as(async (tx) => {
        const { all, accounts, selection } = await numbersFor(tx, sub, { ad_account_id, range, since, until });
        if (!accounts.length) throw new UserFacingError("No Meta ad account is linked to this client account yet.");
        const f = await metaFunnel(tx, sub, {
          since: selection.since,
          until: selection.until,
          model: attributionModel(touch),
          adAccountIds: accounts.map((x) => x.adAccountId),
          matchedOnly: !!ad_account_id && all.length > 1,
          campaignId: campaign_id ?? null,
          adsetId: adset_id ?? null,
          adId: ad_id ?? null,
          pipelineId: pipeline_id ?? null,
        });
        return { f, selection };
      });
      const major = (v: number | null) => (v == null ? null : v / 100);
      const q = new URLSearchParams({ level: "funnel" });
      if (selection.preset === "custom") q.set("since", selection.since), q.set("until", selection.until);
      else q.set("range", selection.preset);
      if (touch !== "first") q.set("touch", touch);
      if (campaign_id) q.set("campaign", campaign_id);
      if (adset_id) q.set("adset", adset_id);
      if (ad_id) q.set("ad", ad_id);
      if (pipeline_id) q.set("pipeline", pipeline_id);
      return {
        touch: f.model,
        range: { since: selection.since, until: selection.until },
        crmCurrency: f.crmCurrency,
        spend: f.spend,
        filter: f.filter,
        pipeline: f.pipelineId ? (f.pipelines.find((p) => p.id === f.pipelineId) ?? null) : null,
        pipelines: f.pipelines,
        steps: f.steps.map((s) => ({ ...s, value: major(s.value), dropValue: major(s.dropValue) })),
        leakage: { ...f.leakage, lostValue: f.leakage.lostValue / 100, openValue: f.leakage.openValue / 100 },
        capped: f.capped,
        appUrl: `${ctx.origin}/s/${sub}/meta-ads?${q.toString()}`,
      };
    },
    { readOnly: true },
  );
}
