import "server-only";
import {
  chooseMetaView,
  createMetaAdsView,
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
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const metricIds = META_METRICS.map((m) => m.id) as [string, ...string[]];
const metricList = (max: number, what: string) =>
  z.array(z.enum(metricIds)).max(max).describe(`${what}, in order: metric ids from list_meta_ads_metrics (up to ${max}).`);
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
      "id, label, format and what it means. lowerIsBetter marks costs (sorted cheapest first). Use the ids in create_meta_ads_view / update_meta_ads_view.",
    {},
    async () => ({
      categories: (Object.entries(META_METRIC_CATEGORIES) as [keyof typeof META_METRIC_CATEGORIES, string][]).map(([key, label]) => ({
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
      add_cards: z.array(z.enum(metricIds)).max(MAX_CARDS).optional(),
      remove_cards: z.array(z.enum(metricIds)).max(MAX_CARDS).optional(),
      add_columns: z.array(z.enum(metricIds)).max(MAX_COLUMNS).optional(),
      remove_columns: z.array(z.enum(metricIds)).max(MAX_COLUMNS).optional(),
      shared: z.boolean().default(false),
      is_default: z.boolean().default(false),
      pinned: z.boolean().default(true),
    },
    async ({ sub_account_id, name, from_preset, from_view_id, cards, columns, add_cards, remove_cards, add_columns, remove_columns, shared, is_default, pinned }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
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
      add_cards: z.array(z.enum(metricIds)).max(MAX_CARDS).optional(),
      remove_cards: z.array(z.enum(metricIds)).max(MAX_CARDS).optional(),
      add_columns: z.array(z.enum(metricIds)).max(MAX_COLUMNS).optional(),
      remove_columns: z.array(z.enum(metricIds)).max(MAX_COLUMNS).optional(),
      is_default: z.boolean().optional(),
      pinned: z.boolean().optional(),
    },
    async ({ sub_account_id, view_id, name, cards, columns, add_cards, remove_cards, add_columns, remove_columns, is_default, pinned }) => {
      const a = await viewer(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const v = await getMetaAdsView(tx, sub, view_id);
        if (!v) throw new UserFacingError("That view isn't there (call list_meta_ads_views).");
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
}
