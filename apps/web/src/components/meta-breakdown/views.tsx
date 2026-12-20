import { chooseMetaView, listMetaAdsViews, META_VIEW_PRESETS, metaViewPreset, STANDARD_VIEW, type MetaAdsView, type MetaViewChoice } from "@asr/core";
import { asUser } from "@/lib/session";
import { MetaViewsBar } from "./customize";
import type { BreakdownParams } from "./view";

/**
 * The Meta Ads view for a page (docs/META_ADS.md "Metrics, cards and columns"): the person's saved views on the client
 * account (RLS: theirs and the team's), and the one to show from `?view=` / `?cards=` / `?cols=` or the defaults.
 */
export async function loadMetaView(subAccountId: string, bp: Pick<BreakdownParams, "view" | "cards" | "cols">): Promise<{ views: MetaAdsView[]; choice: MetaViewChoice }> {
  const views = await asUser((tx) => listMetaAdsViews(tx, subAccountId));
  return { views, choice: chooseMetaView(views, bp) };
}

/** The views bar: presets, pinned and saved views, and Customize. */
export function MetaViews({ subAccountId, views, choice, canShare, focus }: { subAccountId: string; views: MetaAdsView[]; choice: MetaViewChoice; canShare: boolean; focus: "cards" | "columns" }) {
  const base = choice.view
    ? { cards: choice.view.cards.length ? choice.view.cards : STANDARD_VIEW.cards, columns: choice.view.columns.length ? choice.view.columns : STANDARD_VIEW.columns }
    : (({ cards, columns }) => ({ cards, columns }))(metaViewPreset(choice.key) ?? STANDARD_VIEW);
  return (
    <MetaViewsBar
      subAccountId={subAccountId}
      current={{ kind: choice.kind, key: choice.key, name: choice.name, modified: choice.modified, cards: choice.layout.cards, columns: choice.layout.columns, base }}
      presets={META_VIEW_PRESETS.map((p) => ({ key: p.key, name: p.name, description: p.description }))}
      views={views.map((v) => ({ id: v.id, name: v.name, shared: v.shared, pinned: v.pinned, isDefault: v.isDefault, canEdit: !v.shared || canShare }))}
      canShare={canShare}
      focus={focus}
    />
  );
}
