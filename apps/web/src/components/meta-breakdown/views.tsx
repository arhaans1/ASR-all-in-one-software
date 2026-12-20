import {
  chooseMetaView,
  listMetaAdsCustomMetrics,
  listMetaAdsViews,
  META_VIEW_PRESETS,
  metaStageVariables,
  metaViewPreset,
  STANDARD_VIEW,
  type MetaAdsCustomMetric,
  type MetaAdsView,
  type MetaViewChoice,
} from "@asr/core";
import { asUser } from "@/lib/session";
import { MetaViewsBar, type StageVariable } from "./customize";
import type { BreakdownParams } from "./view";

/**
 * The Meta Ads view for a page (docs/META_ADS.md "Metrics, cards and columns"): the person's saved views and custom
 * metrics on the client account (RLS: theirs and the team's), the pipeline stages a formula can use (RLS:
 * Opportunities), and the one to show from `?view=` / `?cards=` / `?cols=` or the defaults.
 */
export async function loadMetaView(
  subAccountId: string,
  bp: Pick<BreakdownParams, "view" | "cards" | "cols">,
): Promise<{ views: MetaAdsView[]; choice: MetaViewChoice; custom: MetaAdsCustomMetric[]; stages: StageVariable[] }> {
  const [views, custom, stages] = await asUser((tx) => Promise.all([listMetaAdsViews(tx, subAccountId), listMetaAdsCustomMetrics(tx, subAccountId), metaStageVariables(tx, subAccountId)]));
  return {
    views,
    choice: chooseMetaView(views, bp),
    custom,
    stages: stages.map((s) => ({ pipeline: s.pipeline, stage: s.stage, variable: s.variable, valueVariable: s.valueVariable })),
  };
}

/** The views bar: presets, pinned and saved views, and Customize (with the custom metric builder). */
export function MetaViews({
  subAccountId,
  views,
  choice,
  custom,
  stages,
  canShare,
  focus,
  preview,
}: {
  subAccountId: string;
  views: MetaAdsView[];
  choice: MetaViewChoice;
  custom: MetaAdsCustomMetric[];
  stages: StageVariable[];
  canShare: boolean;
  focus: "cards" | "columns";
  /** The dates, touch and ad accounts a formula's preview is worked out for. */
  preview: { since: string; until: string; touch: "first" | "last"; adAccountIds: string[] };
}) {
  const base = choice.view
    ? { cards: choice.view.cards.length ? choice.view.cards : STANDARD_VIEW.cards, columns: choice.view.columns.length ? choice.view.columns : STANDARD_VIEW.columns }
    : (({ cards, columns }) => ({ cards, columns }))(metaViewPreset(choice.key) ?? STANDARD_VIEW);
  return (
    <MetaViewsBar
      subAccountId={subAccountId}
      current={{ kind: choice.kind, key: choice.key, name: choice.name, modified: choice.modified, cards: choice.layout.cards, columns: choice.layout.columns, base }}
      presets={META_VIEW_PRESETS.map((p) => ({ key: p.key, name: p.name, description: p.description }))}
      views={views.map((v) => ({ id: v.id, name: v.name, shared: v.shared, pinned: v.pinned, isDefault: v.isDefault, canEdit: !v.shared || canShare }))}
      custom={custom.map((c) => ({ id: c.id, key: c.key, name: c.name, formula: c.formula, format: c.format, lowerIsBetter: c.lowerIsBetter, description: c.description, shared: c.shared, canEdit: !c.shared || canShare }))}
      stages={stages}
      canShare={canShare}
      focus={focus}
      preview={preview}
    />
  );
}
