import { metaAdsViews, subAccounts, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { cleanMetricIds, MAX_CARDS, MAX_COLUMNS, META_VIEW_PRESETS, metaViewPreset, metricIdsParam, STANDARD_VIEW, type MetaViewLayout } from "./meta-metric-catalog";

/**
 * Saved Meta Ads views (docs/META_ADS.md "Metrics, cards and columns"): KPI cards for the Overview and columns for the
 * Campaigns / Ad sets / Ads tables, as metric ids from the catalog. Shared with the account's team (changing those needs
 * "Connect and change Meta Ads") or kept for one person. Everything runs as the person (RLS: Meta Ads module; a
 * personal view only for its owner).
 */
export const MAX_META_VIEWS = 50;

export type MetaAdsView = MetaViewLayout & {
  id: string;
  name: string;
  /** Shared with the account's team (else the person's own). */
  shared: boolean;
  isDefault: boolean;
  pinned: boolean;
  updatedAt: Date;
};

const nameInput = z.string().trim().min(1, "Give the view a name").max(60, "Keep the name under 60 characters");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isMetaViewId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

const SHARED_DENIED = 'Saving a view for the whole team needs "Connect and change Meta Ads". Save it for yourself instead.';

function layoutInput(cards: unknown, columns: unknown): MetaViewLayout {
  const c = cleanMetricIds(Array.isArray(cards) ? cards : [], MAX_CARDS);
  const k = cleanMetricIds(Array.isArray(columns) ? columns : [], MAX_COLUMNS);
  if (!c.length && !k.length) throw new UserFacingError("Pick at least one card or column.");
  return { cards: c, columns: k };
}

const toView = (r: typeof metaAdsViews.$inferSelect): MetaAdsView => ({
  id: r.id,
  name: r.name,
  cards: cleanMetricIds(r.cards, MAX_CARDS),
  columns: cleanMetricIds(r.columns, MAX_COLUMNS),
  shared: r.ownerId === null,
  isDefault: r.isDefault,
  pinned: r.pinned,
  updatedAt: r.updatedAt,
});

/** The views the person sees on this account: pinned first, then shared, then by name. */
export async function listMetaAdsViews(tx: UserTx, subAccountId: string): Promise<MetaAdsView[]> {
  const rows = await tx
    .select()
    .from(metaAdsViews)
    .where(eq(metaAdsViews.subAccountId, subAccountId))
    .orderBy(desc(metaAdsViews.pinned), sql`${metaAdsViews.ownerId} is not null`, asc(sql`lower(${metaAdsViews.name})`))
    .limit(200);
  return rows.map(toView);
}

export async function getMetaAdsView(tx: UserTx, subAccountId: string, id: string): Promise<MetaAdsView | null> {
  if (!isMetaViewId(id)) return null;
  const [r] = await tx.select().from(metaAdsViews).where(and(eq(metaAdsViews.subAccountId, subAccountId), eq(metaAdsViews.id, id)));
  return r ? toView(r) : null;
}

/** Clears the other default in the same scope (shared, or the person's own) before one is set. */
async function clearDefault(tx: UserTx, subAccountId: string, userId: string, shared: boolean, except: string | null) {
  await tx
    .update(metaAdsViews)
    .set({ isDefault: false })
    .where(
      and(
        eq(metaAdsViews.subAccountId, subAccountId),
        eq(metaAdsViews.isDefault, true),
        shared ? isNull(metaAdsViews.ownerId) : eq(metaAdsViews.ownerId, userId),
        except ? ne(metaAdsViews.id, except) : sql`true`,
      ),
    );
}

export type MetaAdsViewInput = { name: string; cards: unknown; columns: unknown; shared?: boolean; isDefault?: boolean; pinned?: boolean };

/** Saves a new view. Returns its id. */
export async function createMetaAdsView(tx: UserTx, subAccountId: string, userId: string, input: MetaAdsViewInput): Promise<string> {
  const name = nameInput.parse(input.name);
  const layout = layoutInput(input.cards, input.columns);
  const shared = !!input.shared;
  const [sub] = await tx.select({ agencyId: subAccounts.agencyId }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  if (!sub) throw new UserFacingError("That account isn't available.");
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(metaAdsViews).where(eq(metaAdsViews.subAccountId, subAccountId));
  if (n >= MAX_META_VIEWS) throw new UserFacingError(`An account can have up to ${MAX_META_VIEWS} saved views. Delete one first.`);
  try {
    if (input.isDefault) await clearDefault(tx, subAccountId, userId, shared, null);
    const [row] = await tx
      .insert(metaAdsViews)
      .values({ agencyId: sub.agencyId, subAccountId, ownerId: shared ? null : userId, name, ...layout, isDefault: !!input.isDefault, pinned: !!input.pinned, createdBy: userId })
      .returning({ id: metaAdsViews.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(shared ? SHARED_DENIED : "You need the Meta Ads module to save views.");
    throw error;
  }
}

export type MetaAdsViewPatch = { name?: string; cards?: unknown; columns?: unknown; isDefault?: boolean; pinned?: boolean };

/** Renames a view, replaces its cards or columns, pins it or makes it the default. Its sharing stays. */
export async function updateMetaAdsView(tx: UserTx, subAccountId: string, userId: string, id: string, patch: MetaAdsViewPatch): Promise<MetaAdsView> {
  const view = await getMetaAdsView(tx, subAccountId, id);
  if (!view) throw new UserFacingError("That view isn't there any more.");
  const set: Partial<typeof metaAdsViews.$inferInsert> = {};
  if (patch.name !== undefined) set.name = nameInput.parse(patch.name);
  if (patch.cards !== undefined || patch.columns !== undefined) {
    const layout = layoutInput(patch.cards ?? view.cards, patch.columns ?? view.columns);
    set.cards = layout.cards;
    set.columns = layout.columns;
  }
  if (patch.pinned !== undefined) set.pinned = patch.pinned;
  if (patch.isDefault !== undefined) set.isDefault = patch.isDefault;
  if (!Object.keys(set).length) return view;
  try {
    if (patch.isDefault) await clearDefault(tx, subAccountId, userId, view.shared, id);
    const rows = await tx
      .update(metaAdsViews)
      .set(set)
      .where(and(eq(metaAdsViews.subAccountId, subAccountId), eq(metaAdsViews.id, id)))
      .returning();
    // RLS hides a row the person may read but not change: nothing comes back.
    if (!rows[0]) throw new UserFacingError(view.shared ? 'Changing a shared view needs "Connect and change Meta Ads".' : "That view isn't there any more.");
    return toView(rows[0]);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError('Changing a shared view needs "Connect and change Meta Ads".');
    throw error;
  }
}

export async function deleteMetaAdsView(tx: UserTx, subAccountId: string, id: string): Promise<void> {
  const view = await getMetaAdsView(tx, subAccountId, id);
  if (!view) throw new UserFacingError("That view isn't there any more.");
  const rows = await tx.delete(metaAdsViews).where(and(eq(metaAdsViews.subAccountId, subAccountId), eq(metaAdsViews.id, id))).returning({ id: metaAdsViews.id });
  if (!rows[0]) throw new UserFacingError('Deleting a shared view needs "Connect and change Meta Ads".');
}

// ── Which view a page shows ──────────────────────────────────────────────────────────────────────────────────────────

export type MetaViewChoice = {
  /** What's open: a built-in preset (its key) or a saved view (its id). */
  kind: "preset" | "view";
  key: string;
  name: string;
  layout: MetaViewLayout;
  /** The cards or columns were changed in the address (`?cards=` / `?cols=`) and aren't saved. */
  modified: boolean;
  /** The view it came from (to update it), when a saved one. */
  view: MetaAdsView | null;
};

/**
 * The view a page shows: `?view=` (a preset key or a saved view's id), else the person's own default, else the
 * account's shared default, else Standard; then `?cards=` / `?cols=` from the customise panel replace its cards or
 * columns. A saved view with no cards (or columns) falls back to Standard's.
 */
export function chooseMetaView(views: MetaAdsView[], params: { view?: string | null; cards?: string | null; cols?: string | null }): MetaViewChoice {
  const saved = params.view ? views.find((v) => v.id === params.view) : undefined;
  const preset = !saved && params.view ? metaViewPreset(params.view) : undefined;
  const fallback = !saved && !preset ? (views.find((v) => v.isDefault && !v.shared) ?? views.find((v) => v.isDefault && v.shared)) : undefined;
  const view = saved ?? fallback ?? null;
  const base: MetaViewLayout = view
    ? { cards: view.cards.length ? view.cards : STANDARD_VIEW.cards, columns: view.columns.length ? view.columns : STANDARD_VIEW.columns }
    : { cards: (preset ?? STANDARD_VIEW).cards, columns: (preset ?? STANDARD_VIEW).columns };
  const cards = metricIdsParam(params.cards, MAX_CARDS);
  const cols = metricIdsParam(params.cols, MAX_COLUMNS);
  const layout = { cards: cards ?? base.cards, columns: cols ?? base.columns };
  const modified = (!!cards && cards.join() !== base.cards.join()) || (!!cols && cols.join() !== base.columns.join());
  return view
    ? { kind: "view", key: view.id, name: view.name, layout, modified, view }
    : { kind: "preset", key: (preset ?? STANDARD_VIEW).key, name: (preset ?? STANDARD_VIEW).name, layout, modified, view: null };
}

/** The built-in presets (for the MCP tools and the picker). */
export const metaViewPresets = () => META_VIEW_PRESETS.map((p) => ({ key: p.key, name: p.name, description: p.description, cards: [...p.cards], columns: [...p.columns] }));
