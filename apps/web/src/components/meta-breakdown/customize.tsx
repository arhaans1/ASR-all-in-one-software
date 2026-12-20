"use client";

import {
  checkFormula,
  MAX_CARDS,
  MAX_COLUMNS,
  META_CUSTOM_METRIC_TEMPLATES,
  META_METRIC_CATEGORIES,
  META_METRIC_FORMATS,
  META_METRICS,
  metaMetric,
  type MetaMetricCategory,
  type MetaMetricFormat,
} from "@asr/core/meta-metric-catalog";
import { ArrowDown, ArrowUp, Calculator, Pencil, Pin, SlidersHorizontal, Star, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { useHref } from "@/components/ads-funnel/controls";
import { Badge, Button, Checkbox, cn, Input, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { createCustomMetricAction, createMetaViewAction, deleteCustomMetricAction, deleteMetaViewAction, previewCustomMetricAction, updateCustomMetricAction, updateMetaViewAction } from "./actions";

export type ViewChip = { key: string; name: string; description?: string };
/** A custom formula metric the person can see (docs/META_ADS.md "Custom metrics"). */
export type CustomMetricInfo = { id: string; key: string; name: string; formula: string; format: MetaMetricFormat; lowerIsBetter: boolean; description: string; shared: boolean; canEdit: boolean };
/** A pipeline stage's formula variables. */
export type StageVariable = { pipeline: string; stage: string; variable: string; valueVariable: string };
type Preview = { since: string; until: string; touch: "first" | "last"; adAccountIds: string[] };
export type SavedViewInfo = { id: string; name: string; shared: boolean; pinned: boolean; isDefault: boolean; canEdit: boolean };
export type CurrentView = {
  kind: "preset" | "view";
  key: string;
  name: string;
  modified: boolean;
  cards: string[];
  columns: string[];
  /** The view's own cards and columns (Reset goes back to these). */
  base: { cards: string[]; columns: string[] };
};

const chip = (on: boolean) => cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap", on ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink");

/**
 * The Meta Ads views bar (docs/META_ADS.md "Metrics, cards and columns"): the built-in presets and pinned saved views as
 * one-click chips (`?view=`), every saved view in a list, and Customize: which KPI cards (Overview) and table columns
 * (Campaigns, Ad sets, Ads) show, in which order, saved as a view for the person or the whole team.
 */
export function MetaViewsBar({
  subAccountId,
  current,
  presets,
  views,
  custom,
  stages,
  canShare,
  focus,
  preview,
}: {
  subAccountId: string;
  current: CurrentView;
  presets: ViewChip[];
  views: SavedViewInfo[];
  custom: CustomMetricInfo[];
  stages: StageVariable[];
  /** "Connect and change Meta Ads": may save views and custom metrics for the whole team. */
  canShare: boolean;
  /** Which list the panel opens on: the Overview's cards or the tables' columns. */
  focus: "cards" | "columns";
  preview: Preview;
}) {
  const href = useHref();
  const router = useRouter();
  const go = (key: string) => href({ view: key, cards: null, cols: null });
  const pinned = views.filter((v) => v.pinned);
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden" data-meta-views="">
      <nav aria-label="Views" className="no-scrollbar flex min-w-0 max-w-full flex-1 gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
        {presets.map((p) => (
          <Link key={p.key} href={go(p.key)} title={p.description} aria-current={current.key === p.key ? "page" : undefined} className={chip(current.key === p.key)} data-view-chip={p.key}>
            {p.name}
          </Link>
        ))}
        {pinned.map((v) => (
          <Link key={v.id} href={go(v.id)} aria-current={current.key === v.id ? "page" : undefined} className={chip(current.key === v.id)} data-view-chip={v.id}>
            <Pin className="size-3" aria-hidden />
            {v.name}
          </Link>
        ))}
      </nav>
      <div className="flex items-center gap-2">
        {views.length ? (
          <Select
            aria-label="Saved views"
            value={current.kind === "view" ? current.key : ""}
            onChange={(e) => e.target.value && router.push(go(e.target.value))}
            className="h-8 w-auto max-w-48 py-0 text-xs"
            data-saved-views=""
          >
            <option value="">Saved views…</option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.isDefault ? " (default)" : ""}
                {v.shared ? "" : " · just me"}
              </option>
            ))}
          </Select>
        ) : null}
        <CustomizePanel subAccountId={subAccountId} current={current} views={views} custom={custom} stages={stages} canShare={canShare} focus={focus} preview={preview} />
      </div>
      {current.modified ? (
        <p className="w-full text-xs text-muted" data-view-modified="">
          Showing your changes to “{current.name}”. Save them in Customize, or{" "}
          <Link href={go(current.key)} className="font-medium text-brand hover:underline">
            go back to the saved one
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}

function CustomizePanel({
  subAccountId,
  current,
  views,
  custom,
  stages,
  canShare,
  focus,
  preview,
}: {
  subAccountId: string;
  current: CurrentView;
  views: SavedViewInfo[];
  custom: CustomMetricInfo[];
  stages: StageVariable[];
  canShare: boolean;
  focus: "cards" | "columns";
  preview: Preview;
}) {
  const href = useHref();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"cards" | "columns" | "custom">(focus);
  const [cards, setCards] = useState(current.cards);
  const [columns, setColumns] = useState(current.columns);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [pin, setPin] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const saved = current.kind === "view" ? views.find((v) => v.id === current.key) : undefined;

  const listTab = tab === "custom" ? focus : tab;
  const list = listTab === "cards" ? cards : columns;
  const setList = listTab === "cards" ? setCards : setColumns;
  const max = listTab === "cards" ? MAX_CARDS : MAX_COLUMNS;
  const customBy = new Map(custom.map((c) => [c.key, c]));
  const labelOf = (id: string) => metaMetric(id)?.label ?? customBy.get(id)?.name ?? id;
  const categoryOf = (id: string) => {
    const m = metaMetric(id);
    return m ? META_METRIC_CATEGORIES[m.category] : customBy.has(id) ? META_METRIC_CATEGORIES.custom : "Not available to you";
  };
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setList(next);
  };
  const toggle = (id: string, on: boolean) => setList(on ? (list.includes(id) || list.length >= max ? list : [...list, id]) : list.filter((x) => x !== id));
  const same = (a: string[], b: string[]) => a.join() === b.join();
  /**
   * The address with these cards and columns. Both are written together whenever either differs from the view's own
   * (so a change made on one tab is never lost when Apply is pressed on the other); both are left out when neither does.
   */
  const target = (view: string | null = null) => {
    const changed = !view && (!same(cards, current.base.cards) || !same(columns, current.base.columns));
    return href({ ...(view ? { view } : {}), cards: changed ? cards.join(",") : null, cols: changed ? columns.join(",") : null });
  };

  const run = (fn: () => Promise<{ ok?: boolean; error?: string; data?: string }>, done: (id?: string) => void, message: string) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.error) return setError(r.error);
      toast.success(message);
      done(r.data);
    });
  };

  const onOpen = (o: boolean) => {
    setOpen(o);
    if (o) {
      setCards(current.cards);
      setColumns(current.columns);
      setTab(focus);
      setError(null);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpen}
      wide
      data-customize-panel=""
      title="Customize this view"
      description="Pick the KPI cards at the top of the Overview and the columns of the Campaigns, Ad sets and Ads tables, and their order."
      trigger={
        <Button variant="secondary" size="sm" data-customize-view="">
          <SlidersHorizontal /> Customize
        </Button>
      }
      footer={
        <div className="space-y-2" data-customize-footer="">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={!cards.length && !columns.length}
              onClick={() => {
                setOpen(false);
                router.push(target());
              }}
              data-apply-view=""
            >
              Apply
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setCards(current.base.cards);
                setColumns(current.base.columns);
              }}
              data-reset-view=""
            >
              Reset to “{current.name}”
            </Button>
            {saved?.canEdit ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => run(() => updateMetaViewAction(subAccountId, saved.id, { cards, columns }), () => (setOpen(false), router.push(target(saved.id)), router.refresh()), "View saved")}
                data-update-view=""
              >
                Save changes to “{saved.name}”
              </Button>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
      }
    >
      <div className="space-y-5">
        <div role="tablist" aria-label="What to customize" className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg bg-surface-muted p-1 text-sm font-medium">
          {(
            [
              ["cards", `KPI cards (${cards.length})`],
              ["columns", `Table columns (${columns.length})`],
              ["custom", `Custom metrics (${custom.length})`],
            ] as const
          ).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={cn("whitespace-nowrap rounded-md px-3 py-1", tab === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")} data-customize-tab={key}>
              {label}
            </button>
          ))}
        </div>

        {tab === "custom" ? (
          <CustomMetrics
            subAccountId={subAccountId}
            custom={custom}
            stages={stages}
            canShare={canShare}
            preview={preview}
            cards={cards}
            columns={columns}
            toggleCard={(key, on) => setCards(on ? (cards.includes(key) || cards.length >= MAX_CARDS ? cards : [...cards, key]) : cards.filter((x) => x !== key))}
            toggleColumn={(key, on) => setColumns(on ? (columns.includes(key) || columns.length >= MAX_COLUMNS ? columns : [...columns, key]) : columns.filter((x) => x !== key))}
            onSaved={(key, created) => {
              if (created) {
                if (focus === "cards") setCards((c) => (c.includes(key) || c.length >= MAX_CARDS ? c : [...c, key]));
                else setColumns((c) => (c.includes(key) || c.length >= MAX_COLUMNS ? c : [...c, key]));
              }
              router.refresh();
            }}
            onDeleted={(key) => {
              setCards((c) => c.filter((x) => x !== key));
              setColumns((c) => c.filter((x) => x !== key));
              router.refresh();
            }}
          />
        ) : (
          <>

        <section aria-label={listTab === "cards" ? "Cards shown, in order" : "Columns shown, in order"}>
          <h3 className="mb-2 text-sm font-semibold text-ink">{listTab === "cards" ? "Cards shown" : "Columns shown"}, in order</h3>
          {list.length ? (
            <ol className="divide-y divide-line rounded-lg border border-line" data-selected-metrics={listTab}>
              {list.map((id, i) => {
                const label = labelOf(id);
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-1.5 text-sm" data-selected-metric={id}>
                    <span className="w-5 text-xs text-muted tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{label}</span>
                      <span className="block truncate text-xs text-muted">{categoryOf(id)}</span>
                    </span>
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move ${label} up`}>
                      <ArrowUp className="size-4" />
                    </button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move ${label} down`}>
                      <ArrowDown className="size-4" />
                    </button>
                    <button type="button" onClick={() => toggle(id, false)} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-danger" aria-label={`Remove ${label}`}>
                      <X className="size-4" />
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="rounded-lg border border-dashed border-line p-3 text-sm text-muted">Nothing yet: tick some below.</p>
          )}
          <p className="mt-1 text-xs text-muted">
            Up to {max}. {listTab === "cards" ? "Cards show on the Overview." : "Columns show on the Campaigns, Ad sets and Ads tables; click a column's name there to sort by it."}
          </p>
        </section>

        <section aria-label="All metrics">
          <h3 className="mb-2 text-sm font-semibold text-ink">All metrics</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {(Object.keys(META_METRIC_CATEGORIES) as MetaMetricCategory[]).map((cat) => {
              const options =
                cat === "custom"
                  ? custom.map((c) => ({ id: c.key, label: c.name, description: c.description || c.formula }))
                  : META_METRICS.filter((m) => m.category === cat).map((m) => ({ id: m.id, label: m.label, description: m.description }));
              return (
                <fieldset key={cat} className="space-y-1" data-metric-category={cat}>
                  <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{META_METRIC_CATEGORIES[cat]}</legend>
                  {options.map((m) => (
                    <Checkbox
                      key={m.id}
                      label={
                        <span>
                          {m.label} <span className="text-xs text-muted">· {m.description}</span>
                        </span>
                      }
                      checked={list.includes(m.id)}
                      disabled={!list.includes(m.id) && list.length >= max}
                      onChange={(e) => toggle(m.id, e.target.checked)}
                      className="flex items-start"
                      data-metric-option={m.id}
                    />
                  ))}
                  {cat === "custom" && !options.length ? (
                    <button type="button" className="text-left text-xs font-medium text-brand hover:underline" onClick={() => setTab("custom")}>
                      Make your own from a formula →
                    </button>
                  ) : null}
                </fieldset>
              );
            })}
          </div>
        </section>
          </>
        )}

        <form
          className="space-y-2 rounded-lg border border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => createMetaViewAction(subAccountId, { name, cards, columns, shared, isDefault, pinned: pin }),
              (id) => {
                setOpen(false);
                setName("");
                if (id) router.push(target(id));
                router.refresh();
              },
              "View saved",
            );
          }}
          data-save-view=""
        >
          <p className="text-sm font-medium text-ink">Save as a new view</p>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Weekly client review" aria-label="View name" maxLength={60} required />
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <Checkbox label="Pin to the bar" checked={pin} onChange={(e) => setPin(e.target.checked)} />
            <Checkbox label="Open by default" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            <Checkbox label="Share with the team" checked={shared} disabled={!canShare} onChange={(e) => setShared(e.target.checked)} title={canShare ? undefined : 'Needs "Connect and change Meta Ads"'} />
          </div>
          <Button type="submit" size="sm" variant="secondary" disabled={busy || !name.trim() || (!cards.length && !columns.length)}>
            Save view
          </Button>
        </form>

        {saved?.canEdit ? (
          <div className="flex flex-wrap items-center gap-2 text-xs" data-manage-view="">
            <span className="font-medium text-muted">“{saved.name}”:</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => updateMetaViewAction(subAccountId, saved.id, { pinned: !saved.pinned }), () => router.refresh(), saved.pinned ? "Unpinned" : "Pinned")}>
              <Pin /> {saved.pinned ? "Unpin" : "Pin"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => updateMetaViewAction(subAccountId, saved.id, { isDefault: !saved.isDefault }), () => router.refresh(), saved.isDefault ? "No longer the default" : "Opens by default now")}>
              <Star /> {saved.isDefault ? "Stop opening by default" : "Open by default"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-danger"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Delete the view “${saved.name}”?`)) return;
                run(() => deleteMetaViewAction(subAccountId, saved.id), () => (setOpen(false), router.push(href({ view: null, cards: null, cols: null })), router.refresh()), "View deleted");
              }}
              data-delete-view=""
            >
              Delete
            </Button>
          </div>
        ) : null}

      </div>
    </Sheet>
  );
}

type Draft = { key: string | null; name: string; formula: string; format: MetaMetricFormat; lowerIsBetter: boolean; description: string; shared: boolean };
const EMPTY_DRAFT: Draft = { key: null, name: "", formula: "", format: "count", lowerIsBetter: false, description: "", shared: false };

/**
 * The custom metric builder (docs/META_ADS.md "Custom metrics"): the person's and the team's formula metrics (add as a
 * card or a column, edit, delete), one-click leakage templates, and a form with a live formula check, a metric picker
 * (the catalog and pipeline stages) and a preview on the page's dates.
 */
function CustomMetrics({
  subAccountId,
  custom,
  stages,
  canShare,
  preview,
  cards,
  columns,
  toggleCard,
  toggleColumn,
  onSaved,
  onDeleted,
}: {
  subAccountId: string;
  custom: CustomMetricInfo[];
  stages: StageVariable[];
  canShare: boolean;
  preview: Preview;
  cards: string[];
  columns: string[];
  toggleCard: (key: string, on: boolean) => void;
  toggleColumn: (key: string, on: boolean) => void;
  onSaved: (key: string, created: boolean) => void;
  onDeleted: (key: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const check = draft.formula.trim() ? checkFormula(draft.formula) : null;
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    if ("formula" in patch || "format" in patch) setResult(null);
  };
  const insert = (id: string) => {
    if (!id) return;
    set({ formula: draft.formula.trim() ? `${draft.formula.trimEnd()} ${/[+\-*/(]$/.test(draft.formula.trim()) ? "" : "+ "}${id}` : id });
  };
  const run = (fn: () => Promise<{ error?: string; data?: string }>, done: (data?: string) => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.error) return setError(r.error);
      done(r.data);
    });
  };
  const save = () =>
    run(
      () =>
        draft.key
          ? updateCustomMetricAction(subAccountId, draft.key, { name: draft.name, formula: draft.formula, format: draft.format, lowerIsBetter: draft.lowerIsBetter, description: draft.description })
          : createCustomMetricAction(subAccountId, { name: draft.name, formula: draft.formula, format: draft.format, lowerIsBetter: draft.lowerIsBetter, description: draft.description, shared: draft.shared }),
      (key) => {
        toast.success(draft.key ? "Custom metric saved" : "Custom metric saved and added. Apply to see it.");
        if (key) onSaved(key, !draft.key);
        setDraft(EMPTY_DRAFT);
        setResult(null);
      },
    );

  return (
    <div className="space-y-5" data-custom-metrics="">
      <section aria-label="Custom metrics">
        <h3 className="mb-2 text-sm font-semibold text-ink">Custom metrics</h3>
        {custom.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {custom.map((c) => (
              <li key={c.key} className="space-y-1.5 px-3 py-2 text-sm" data-custom-metric={c.key}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{c.name}</span>
                  <Badge tone={c.shared ? "brand" : "neutral"}>{c.shared ? "Team" : "Just me"}</Badge>
                  <span className="text-xs text-muted">{META_METRIC_FORMATS[c.format]}</span>
                </div>
                <code className="block break-all rounded bg-surface-muted px-2 py-1 font-mono text-xs text-ink">{c.formula}</code>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant={cards.includes(c.key) ? "secondary" : "ghost"} aria-pressed={cards.includes(c.key)} onClick={() => toggleCard(c.key, !cards.includes(c.key))} data-custom-card={c.key}>
                    {cards.includes(c.key) ? "✓ Card" : "+ Card"}
                  </Button>
                  <Button size="sm" variant={columns.includes(c.key) ? "secondary" : "ghost"} aria-pressed={columns.includes(c.key)} onClick={() => toggleColumn(c.key, !columns.includes(c.key))} data-custom-column={c.key}>
                    {columns.includes(c.key) ? "✓ Column" : "+ Column"}
                  </Button>
                  {c.canEdit ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDraft({ key: c.key, name: c.name, formula: c.formula, format: c.format, lowerIsBetter: c.lowerIsBetter, description: c.description, shared: c.shared });
                          setResult(null);
                          setError(null);
                        }}
                        aria-label={`Edit ${c.name}`}
                      >
                        <Pencil /> Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        disabled={busy}
                        aria-label={`Delete ${c.name}`}
                        onClick={() => {
                          if (!window.confirm(`Delete the custom metric “${c.name}”? Views that show it just leave it out.`)) return;
                          run(() => deleteCustomMetricAction(subAccountId, c.key), () => (toast.success("Custom metric deleted"), onDeleted(c.key)));
                        }}
                      >
                        <Trash2 /> Delete
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-line p-3 text-sm text-muted">None yet. Start from a template below or write your own formula.</p>
        )}
      </section>

      <section aria-label="Templates">
        <h3 className="mb-2 text-sm font-semibold text-ink">Leakage and lost-money templates</h3>
        <div className="flex flex-wrap gap-1.5">
          {META_CUSTOM_METRIC_TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              title={t.description}
              className={chip(draft.key === null && draft.name === t.name)}
              onClick={() => {
                setDraft({ ...EMPTY_DRAFT, name: t.name, formula: t.formula, format: t.format, lowerIsBetter: t.lowerIsBetter, description: t.description });
                setResult(null);
                setError(null);
              }}
              data-custom-template={t.id}
            >
              {t.name}
            </button>
          ))}
        </div>
      </section>

      <form
        className="space-y-3 rounded-lg border border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        data-custom-metric-form=""
      >
        <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
          <Calculator className="size-4" aria-hidden /> {draft.key ? `Edit “${draft.name || "metric"}”` : "New custom metric"}
        </p>
        <label className="block text-xs font-medium text-muted">
          Name
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Money lost on abandoned carts" maxLength={60} required className="mt-1" aria-label="Metric name" />
        </label>
        <div>
          <label className="block text-xs font-medium text-muted" htmlFor="custom-metric-formula">
            Formula
          </label>
          <Textarea
            id="custom-metric-formula"
            value={draft.formula}
            onChange={(e) => set({ formula: e.target.value })}
            rows={2}
            maxLength={500}
            spellCheck={false}
            placeholder="(meta_add_to_cart - meta_purchases) * aov"
            className="mt-1 font-mono text-sm"
            aria-describedby="custom-metric-formula-help"
            aria-invalid={check ? !check.ok : undefined}
            data-custom-formula=""
          />
          <p id="custom-metric-formula-help" className={cn("mt-1 text-xs", check && !check.ok ? "text-danger" : "text-muted")} data-formula-check={check ? (check.ok ? "ok" : "error") : ""}>
            {check ? (check.ok ? `✓ Uses ${check.vars.length ? check.vars.join(", ") : "numbers only"}` : check.error) : "+ − × ÷ and brackets, numbers and metric ids. Percentages count as fractions (25% = 0.25) and money in whole units (₹5,000 = 5000)."}
          </p>
          <Select aria-label="Insert a metric" value="" onChange={(e) => insert(e.target.value)} className="mt-2 h-8 py-0 text-xs" data-insert-metric="">
            <option value="">Insert a metric…</option>
            {(Object.keys(META_METRIC_CATEGORIES) as MetaMetricCategory[])
              .filter((cat) => cat !== "custom")
              .map((cat) => (
                <optgroup key={cat} label={META_METRIC_CATEGORIES[cat]}>
                  {META_METRICS.filter((m) => m.category === cat).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.id})
                    </option>
                  ))}
                </optgroup>
              ))}
            {stages.length ? (
              <optgroup label="Pipeline stages (deals that reached it)">
                {stages.flatMap((s) => [
                  <option key={s.variable} value={s.variable}>
                    {s.pipeline} › {s.stage}: deals
                  </option>,
                  <option key={s.valueVariable} value={s.valueVariable}>
                    {s.pipeline} › {s.stage}: value
                  </option>,
                ])}
              </optgroup>
            ) : null}
          </Select>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-muted">
            Format
            <Select value={draft.format} onChange={(e) => set({ format: e.target.value as MetaMetricFormat })} className="mt-1" aria-label="Format">
              {(Object.keys(META_METRIC_FORMATS) as MetaMetricFormat[]).map((f) => (
                <option key={f} value={f}>
                  {META_METRIC_FORMATS[f]}
                </option>
              ))}
            </Select>
          </label>
          <label className="block text-xs font-medium text-muted">
            Description
            <Input value={draft.description} onChange={(e) => set({ description: e.target.value })} maxLength={200} placeholder="What it shows, in a line" className="mt-1" aria-label="Description" />
          </label>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <Checkbox label="Lower is better (sorts smallest first)" checked={draft.lowerIsBetter} onChange={(e) => set({ lowerIsBetter: e.target.checked })} />
          {draft.key ? null : <Checkbox label="Share with the team" checked={draft.shared} disabled={!canShare} onChange={(e) => set({ shared: e.target.checked })} title={canShare ? undefined : 'Needs "Connect and change Meta Ads"'} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={busy || !draft.name.trim() || !check?.ok} data-save-custom-metric="">
            {draft.key ? "Save changes" : "Save metric"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy || !check?.ok}
            onClick={() => run(() => previewCustomMetricAction(subAccountId, { formula: draft.formula, format: draft.format }, preview), (v) => setResult(v ?? "—"))}
            data-preview-custom-metric=""
          >
            Preview
          </Button>
          {draft.key || draft.name || draft.formula ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => (setDraft(EMPTY_DRAFT), setResult(null), setError(null))}>
              Clear
            </Button>
          ) : null}
          {result != null ? (
            <span className="text-sm text-muted" data-custom-preview="">
              For these dates: <span className="font-semibold text-ink tabular-nums">{result}</span>
            </span>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}
