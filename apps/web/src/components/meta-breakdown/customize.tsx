"use client";

import { MAX_CARDS, MAX_COLUMNS, META_METRIC_CATEGORIES, META_METRICS, metaMetric, type MetaMetricCategory } from "@asr/core/meta-metric-catalog";
import { ArrowDown, ArrowUp, Pin, SlidersHorizontal, Star, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { useHref } from "@/components/ads-funnel/controls";
import { Button, Checkbox, cn, Input, Select } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { createMetaViewAction, deleteMetaViewAction, updateMetaViewAction } from "./actions";

export type ViewChip = { key: string; name: string; description?: string };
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
  canShare,
  focus,
}: {
  subAccountId: string;
  current: CurrentView;
  presets: ViewChip[];
  views: SavedViewInfo[];
  /** "Connect and change Meta Ads": may save views for the whole team. */
  canShare: boolean;
  /** Which list the panel opens on: the Overview's cards or the tables' columns. */
  focus: "cards" | "columns";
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
        <CustomizePanel subAccountId={subAccountId} current={current} views={views} canShare={canShare} focus={focus} />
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

function CustomizePanel({ subAccountId, current, views, canShare, focus }: { subAccountId: string; current: CurrentView; views: SavedViewInfo[]; canShare: boolean; focus: "cards" | "columns" }) {
  const href = useHref();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"cards" | "columns">(focus);
  const [cards, setCards] = useState(current.cards);
  const [columns, setColumns] = useState(current.columns);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [pin, setPin] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const saved = current.kind === "view" ? views.find((v) => v.id === current.key) : undefined;

  const list = tab === "cards" ? cards : columns;
  const setList = tab === "cards" ? setCards : setColumns;
  const max = tab === "cards" ? MAX_CARDS : MAX_COLUMNS;
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setList(next);
  };
  const toggle = (id: string, on: boolean) => setList(on ? (list.includes(id) || list.length >= max ? list : [...list, id]) : list.filter((x) => x !== id));
  const same = (a: string[], b: string[]) => a.join() === b.join();
  /** The address with these cards and columns (left out where they're the view's own). */
  const target = (view: string | null = null) =>
    href({
      ...(view ? { view } : {}),
      cards: view || same(cards, current.base.cards) ? null : cards.join(","),
      cols: view || same(columns, current.base.columns) ? null : columns.join(","),
    });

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
      title="Customize this view"
      description="Pick the KPI cards at the top of the Overview and the columns of the Campaigns, Ad sets and Ads tables, and their order."
      trigger={
        <Button variant="secondary" size="sm" data-customize-view="">
          <SlidersHorizontal /> Customize
        </Button>
      }
    >
      <div className="space-y-5" data-customize-panel="">
        <div role="tablist" aria-label="What to customize" className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium">
          {(
            [
              ["cards", `KPI cards (${cards.length})`],
              ["columns", `Table columns (${columns.length})`],
            ] as const
          ).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={cn("rounded-md px-3 py-1", tab === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
              {label}
            </button>
          ))}
        </div>

        <section aria-label={tab === "cards" ? "Cards shown, in order" : "Columns shown, in order"}>
          <h3 className="mb-2 text-sm font-semibold text-ink">{tab === "cards" ? "Cards shown" : "Columns shown"}, in order</h3>
          {list.length ? (
            <ol className="divide-y divide-line rounded-lg border border-line" data-selected-metrics={tab}>
              {list.map((id, i) => {
                const m = metaMetric(id);
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-1.5 text-sm" data-selected-metric={id}>
                    <span className="w-5 text-xs text-muted tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{m?.label ?? id}</span>
                      <span className="block truncate text-xs text-muted">{m ? META_METRIC_CATEGORIES[m.category] : ""}</span>
                    </span>
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move ${m?.label ?? id} up`}>
                      <ArrowUp className="size-4" />
                    </button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move ${m?.label ?? id} down`}>
                      <ArrowDown className="size-4" />
                    </button>
                    <button type="button" onClick={() => toggle(id, false)} className="rounded p-1 text-muted hover:bg-surface-muted hover:text-danger" aria-label={`Remove ${m?.label ?? id}`}>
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
            Up to {max}. {tab === "cards" ? "Cards show on the Overview." : "Columns show on the Campaigns, Ad sets and Ads tables; click a column's name there to sort by it."}
          </p>
        </section>

        <section aria-label="All metrics">
          <h3 className="mb-2 text-sm font-semibold text-ink">All metrics</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {(Object.keys(META_METRIC_CATEGORIES) as MetaMetricCategory[]).map((cat) => (
              <fieldset key={cat} className="space-y-1">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{META_METRIC_CATEGORIES[cat]}</legend>
                {META_METRICS.filter((m) => m.category === cat).map((m) => (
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
              </fieldset>
            ))}
          </div>
        </section>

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

        <div className="sticky bottom-0 -mx-6 space-y-2 border-t border-line bg-surface px-6 py-3">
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
      </div>
    </Sheet>
  );
}
