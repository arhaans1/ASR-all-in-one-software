"use client";

import type { CustomFieldDef } from "@asr/core";
import { visibleFieldSections, type CustomFieldGroup, type FieldSection } from "@asr/core/custom-field-sections";
import { firstKey, shortPage, siteOf, TOUCH_KEYS, touchSummary, type TouchKey, type TouchSummary } from "@asr/core/tracking-fields";
import { ChevronDown, ExternalLink, Lock, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { CustomFieldInput } from "./custom-field-input";
import { Card, Input } from "./ui";
import { cn } from "./ui/cn";

/** localStorage keys: collapsed sections per person and client account, and the "Hide empty fields" switch. */
export const collapsedKey = (userId: string, subAccountId: string) => `asr:contact-sections:${userId}:${subAccountId}`;
export const hideEmptyKey = (userId: string) => `asr:contact-hide-empty:${userId}`;
/** On the contact page: which groups someone opened or closed (the rest follow the default). */
const openKey = (userId: string, subAccountId: string) => `asr:contact-groups:${userId}:${subAccountId}`;

function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeStore(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows and blocked storage: the page still works, it just won't remember.
  }
}

/**
 * The contact's custom fields, one collapsible card per group in group order (then Ungrouped).
 * Each card saves only its own fields; read-only fields (tracking) are shown, never edited.
 * A search box and "Hide empty fields" filter what's shown.
 */
export function ContactFieldSections({
  sections,
  values,
  display,
  userId,
  subAccountId,
  action,
  defaultHideEmpty = false,
  search: searchProp,
  hideEmpty: hideEmptyProp,
  firstFilledOpen = false,
  autoSave,
  touchDates,
}: {
  sections: FieldSection[];
  values: Record<string, unknown>;
  /** How each value reads (formatted on the server), by field key. */
  display: Record<string, string>;
  userId: string;
  subAccountId: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Before the saved choice loads (and in tests). */
  defaultHideEmpty?: boolean;
  /** Set by the contact page's About column, which has its own search box and "Hide empty" (no toolbar here then). */
  search?: string;
  hideEmpty?: boolean;
  /** The contact page: only the first group with a value starts open (each person's own choice is remembered). */
  firstFilledOpen?: boolean;
  /**
   * The contact page: no Save buttons, each group saves itself when a choice changes or a typed field is left (or on
   * Enter), with Undo in the toast. Every save goes through this (the About column's "Saving… / Auto-saved" mark).
   */
  autoSave?: (save: Promise<ActionState>) => Promise<ActionState>;
  /** When the first and the latest tracked visits happened, as they read ("14 Dec 2026"), for Tracking details. */
  touchDates?: { first: string | null; latest: string | null };
}) {
  const controlled = searchProp !== undefined;
  const [ownSearch, setSearch] = useState("");
  const [ownHideEmpty, setHideEmpty] = useState(defaultHideEmpty);
  const search = searchProp ?? ownSearch;
  const hideEmpty = hideEmptyProp ?? ownHideEmpty;
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [technical, setTechnical] = useState(false);
  useEffect(() => {
    setHideEmpty(readStore(hideEmptyKey(userId), defaultHideEmpty));
    if (firstFilledOpen) setOverrides(readStore(openKey(userId, subAccountId), {}));
    else setOverrides(Object.fromEntries(readStore<string[]>(collapsedKey(userId, subAccountId), []).map((id) => [id, false])));
  }, [userId, subAccountId, defaultHideEmpty, firstFilledOpen]);

  // "View all UTMs" (Lead & source) opens Tracking details with its technical details, and scrolls to it.
  useEffect(() => {
    const open = (e: Event) => {
      const { key, technical: tech } = (e as CustomEvent<OpenGroupDetail>).detail;
      const target = sections.find((s) => s.group?.systemKey === key);
      if (!target?.group) return;
      const id = target.group.id;
      setOverrides((o) => ({ ...o, [id]: true }));
      if (tech) setTechnical(true);
      requestAnimationFrame(() => document.querySelector(`[data-section-key="${key}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    };
    window.addEventListener(OPEN_GROUP_EVENT, open);
    return () => window.removeEventListener(OPEN_GROUP_EVENT, open);
  }, [sections]);

  // Groups without any fields (e.g. Tracking details before tracking is on) aren't shown on contacts.
  const withFields = useMemo(() => sections.filter((s) => s.fields.length > 0), [sections]);
  const shown = useMemo(() => visibleFieldSections(withFields, values, { hideEmpty, search, format: (d) => display[d.key] ?? "" }), [withFields, values, hideEmpty, search, display]);
  if (withFields.length === 0) return null;

  const sectionId = (g: CustomFieldGroup | null) => g?.id ?? "ungrouped";
  const filled = (s: FieldSection) => s.fields.some((f) => (display[f.key] ?? "") !== "");
  // Tracking details never opens by itself: it's reference, not something you work in.
  const firstFilled = withFields.find((s) => s.group?.systemKey !== "tracking" && filled(s));
  const trackingId = withFields.find((s) => s.group?.systemKey === "tracking")?.group?.id;
  const isOpen = (id: string) => {
    if (overrides[id] !== undefined) return overrides[id];
    if (id === trackingId) return false;
    if (!firstFilledOpen) return true;
    return firstFilled ? sectionId(firstFilled.group) === id : false;
  };
  const toggle = (id: string) => {
    const next = { ...overrides, [id]: !isOpen(id) };
    setOverrides(next);
    if (firstFilledOpen) writeStore(openKey(userId, subAccountId), next);
    else writeStore(collapsedKey(userId, subAccountId), Object.keys(next).filter((k) => next[k] === false));
  };
  const searching = search.trim() !== "";

  return (
    <div className={controlled ? "space-y-3" : "space-y-4"} data-testid="contact-field-sections">
      {controlled ? null : (
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search fields" aria-label="Search fields" className="pl-8" />
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={hideEmpty}
            onChange={(e) => {
              setHideEmpty(e.target.checked);
              writeStore(hideEmptyKey(userId), e.target.checked);
            }}
            className="size-4 accent-[var(--brand)]"
          />
          Hide empty fields
        </label>
      </div>
      )}

      {shown.length === 0 && !controlled ? <p className="text-sm text-muted">{searching ? "No fields match your search." : "No filled-in fields."}</p> : null}

      {shown.map((s) => {
        const id = sectionId(s.group);
        // A search opens every matching section.
        const open = searching || isOpen(id);
        const editable = s.fields.filter((f) => !f.readOnly);
        const locked = s.fields.filter((f) => f.readOnly);
        return (
          <section key={id} data-section={s.group?.name ?? "Ungrouped"} data-section-key={s.group?.systemKey ?? undefined} className="scroll-mt-28">
          <Card className={controlled ? "rounded-xl shadow-xs" : undefined}>
            <button type="button" onClick={() => toggle(id)} aria-expanded={open} className={cn("flex w-full items-center justify-between gap-2 text-left", controlled ? "px-4 py-3" : "px-5 py-3.5")}>
              <span className="text-sm font-semibold text-ink">{s.group?.name ?? "Other details"}</span>
              <ChevronDown className={cn("size-4 text-muted transition", open ? "rotate-180" : "")} aria-hidden />
            </button>
            {/* Closed groups stay on the page (hidden), so their values and inputs are still there. */}
            <div hidden={!open} className={cn("space-y-4 border-t border-line", controlled ? "px-4 pt-3 pb-4" : "px-5 pt-4 pb-5")}>
                {s.group?.systemKey === "tracking" ? (
                  <TrackingDetails fields={locked} display={display} values={values} dates={touchDates} technical={searching || technical} onTechnical={setTechnical} />
                ) : locked.length ? (
                  <ReadOnlyList fields={locked} display={display} />
                ) : null}
                {editable.length && autoSave ? (
                  <AutoSaveFields action={action} track={autoSave} label={s.group?.name ?? "Other details"} values={values}>
                    {editable.map((def: CustomFieldDef) => (
                      <div key={def.id} data-field={def.key}>
                        <CustomFieldInput def={def} value={values[def.key]} />
                      </div>
                    ))}
                  </AutoSaveFields>
                ) : editable.length ? (
                  <ActionForm action={action} className="space-y-4" successMessage="Saved.">
                    {editable.map((def: CustomFieldDef) => (
                      <div key={def.id} data-field={def.key}>
                        <CustomFieldInput def={def} value={values[def.key]} />
                      </div>
                    ))}
                    <div className="flex justify-end">
                      <SubmitButton size="sm">Save</SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
            </div>
          </Card>
          </section>
        );
      })}
    </div>
  );
}

/** Typed fields save when they're left (or on Enter); choices (lists, ticks, dates) save as soon as they change. */
const TYPED = new Set(["text", "email", "tel", "number", "url", "time", "datetime-local", "search", "password"]);
const typed = (el: EventTarget) => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TYPED.has(el.type));
type Snapshot = [string, string][];
const snapshot = (form: HTMLFormElement): Snapshot => [...new FormData(form).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]);
const same = (a: Snapshot | null, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One custom-field group that saves itself (docs/CONTACTS.md "Contact page"): the whole group is sent, as with the
 * Save button before, but only when something in it changed. Undo sends the group as it was before that change and
 * shows those values again once the page has them.
 */
function AutoSaveFields({
  action,
  track,
  label,
  values,
  children,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  track: (save: Promise<ActionState>) => Promise<ActionState>;
  label: string;
  values: Record<string, unknown>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const saved = useRef<Snapshot | null>(null);
  const undone = useRef(false);
  const [version, setVersion] = useState(0);
  // What's saved now: read from the inputs each time they're (re)drawn.
  useEffect(() => {
    if (ref.current) saved.current = snapshot(ref.current);
  }, [version]);
  // After an Undo, draw the inputs again from the values the server sent back.
  useEffect(() => {
    if (!undone.current) return;
    undone.current = false;
    setVersion((v) => v + 1);
  }, [values]);

  const send = async (next: Snapshot, previous: Snapshot, undo: boolean) => {
    const form = new FormData();
    for (const [k, v] of next) form.append(k, v);
    saved.current = next;
    const res = await track(action(undefined, form));
    if (res?.error) {
      saved.current = previous;
      toast.error(res.error);
      return;
    }
    if (undo) {
      undone.current = true;
      toast.success(`${label}: change undone.`);
      return;
    }
    toast.success(`${label} saved.`, { action: { label: "Undo", onClick: () => void send(previous, next, true) } });
  };
  const check = () => {
    const form = ref.current;
    if (!form || !saved.current) return;
    const next = snapshot(form);
    if (same(saved.current, next)) return;
    void send(next, saved.current, false);
  };

  return (
    <form
      key={version}
      ref={ref}
      className="space-y-4"
      data-autosave
      onSubmit={(e) => {
        e.preventDefault();
        check();
      }}
      onChange={(e) => {
        if (!typed(e.target)) check();
      }}
      onBlur={(e) => {
        if (typed(e.target)) check();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement && typed(e.target)) {
          e.preventDefault();
          check();
        }
      }}
    >
      {children}
    </form>
  );
}

const TOUCH_SET = new Set<string>(TOUCH_KEYS);
const FIRST_SET = new Set<string>(TOUCH_KEYS.map(firstKey));

/** Opens a field group by its system key (e.g. "tracking"), with its technical details when asked. */
export const OPEN_GROUP_EVENT = "asr:open-field-group";
type OpenGroupDetail = { key: string; technical?: boolean };
export function openFieldGroup(key: string, technical = false) {
  window.dispatchEvent(new CustomEvent<OpenGroupDetail>(OPEN_GROUP_EVENT, { detail: { key, technical } }));
}

/** Read-only fields as label / value rows. */
function ReadOnlyList({ fields, display }: { fields: CustomFieldDef[]; display: Record<string, string> }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      {fields.map((f) => (
        <div key={f.id} className="contents" data-field={f.key}>
          <dt className="flex items-center gap-1.5 text-muted">
            <Lock className="size-3" aria-label="Read-only" /> {f.label}
          </dt>
          <dd className="break-words text-ink">{display[f.key] || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Tracking details (docs/CONTACTS.md "Tracking details"): the first and the latest touch in plain words (source,
 * medium, campaign, ad set, ad, the three ad ids and placement, always listed; page, referrer, date). Every raw value (UTMs, click ids, cookies, visitor ids, browser, IP) is behind
 * "Show technical details".
 */
function TrackingDetails({
  fields,
  display,
  values,
  dates,
  technical,
  onTechnical,
}: {
  fields: CustomFieldDef[];
  display: Record<string, string>;
  values: Record<string, unknown>;
  dates?: { first: string | null; latest: string | null };
  technical: boolean;
  onTechnical: (open: boolean) => void;
}) {
  const first = touchSummary(values, "first");
  const latest = touchSummary(values, "latest");
  // Each value is shown once: what the touch cards already show (source, medium, campaign, ad, pages, referrer) isn't
  // repeated in the technical details, and empty fields are left out there.
  const inCards = cardKeys(first, latest, values);
  const rest = fields.filter((f) => !TOUCH_SET.has(f.key) && !FIRST_SET.has(f.key) && !inCards.has(f.key) && (display[f.key] ?? "") !== "");
  const rawId = useId();
  return (
    <div className="space-y-3" data-testid="tracking-details">
      {first || latest ? (
        <div className="grid gap-2">
          {first ? <TouchCard title="First touch" date={dates?.first ?? null} touch={first} pageLabel="Landing page" which="first" /> : null}
          {latest ? <TouchCard title="Latest touch" date={dates?.latest ?? null} touch={latest} pageLabel="Last page" which="latest" /> : null}
        </div>
      ) : (
        <p className="text-sm text-muted">No ad, campaign or referrer recorded for this contact.</p>
      )}
      <button
        type="button"
        aria-expanded={technical}
        aria-controls={rawId}
        onClick={() => onTechnical(!technical)}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink"
      >
        <ChevronDown className={cn("size-3.5 transition-transform", technical && "rotate-180")} aria-hidden />
        {technical ? "Hide technical details" : "Show technical details"}
      </button>
      <div id={rawId} hidden={!technical} className="space-y-4 border-t border-line pt-3" data-testid="tracking-technical">
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Lock className="size-3" aria-hidden /> Filled in by tracking; read-only.
        </p>
        <TrackingTouches fields={fields} display={display} skip={inCards} />
        {rest.length ? <ReadOnlyList fields={rest} display={display} /> : null}
      </div>
    </div>
  );
}

function TouchCard({ title, date, touch, pageLabel, which }: { title: string; date: string | null; touch: TouchSummary; pageLabel: string; which: "first" | "latest" }) {
  // Always the same ad rows, "—" when empty, so a missing ad set or id stands out (docs/CONTACTS.md "Tracking details").
  const id = (v: string | null) => (v ? <span className="break-all tabular-nums">{v}</span> : "—");
  const rows: [string, ReactNode][] = [
    ["Source", touch.source ?? touch.channel],
    ["Medium", touch.medium ?? "—"],
    ["Campaign", touch.campaign ?? "—"],
    ["Ad set", touch.adset ?? "—"],
    ["Ad", touch.adName ?? "—"],
    ["Campaign ID", id(touch.campaignId)],
    ["Ad set ID", id(touch.adsetId)],
    ["Ad ID", id(touch.adId)],
    ["Placement", touch.placement ?? "—"],
  ];
  if (touch.page) rows.push([pageLabel, <PageLink key="p" url={touch.page} label={shortPage(touch.page)} />]);
  if (touch.referrer) rows.push(["Referrer", <PageLink key="r" url={touch.referrer} label={siteOf(touch.referrer)} />]);
  return (
    <section className="rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5" data-touch={which}>
      <h3 className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-wide text-muted uppercase">{title}</span>
        {date ? <span className="text-xs text-muted">{date}</span> : null}
      </h3>
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents" data-touch-row={label}>
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 break-words text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function PageLink({ url, label }: { url: string; label: string }) {
  if (!/^https?:\/\//i.test(url)) return <span>{label}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" title={url} className="inline-flex max-w-full items-center gap-1 text-brand hover:underline">
      <span className="truncate">{label}</span>
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </a>
  );
}

/** The fields the First touch and Latest touch cards show (as `touchSummary` reads them), so they aren't listed twice. */
function cardKeys(first: TouchSummary | null, latest: TouchSummary | null, values: Record<string, unknown>): Set<string> {
  const keys = new Set<string>();
  const filled = (k: string) => typeof values[k] === "string" && (values[k] as string).trim() !== "";
  for (const [touch, key] of [
    [first, firstKey],
    [latest, (k: TouchKey) => k],
  ] as const) {
    if (!touch) continue;
    // The cards always list these rows (ad set, ad, the three ids and placement too).
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_adset", "utm_ad", "utm_adset_id", "utm_ad_id", "placement"] as const) keys.add(key(k));
    keys.add(filled(key("utm_campaign_id")) ? key("utm_campaign_id") : key("utm_id"));
  }
  if (first?.page) keys.add("landing_page_url");
  if (first?.referrer) keys.add("initial_referrer");
  if (latest?.page) keys.add("event_source_url");
  return keys;
}

/**
 * The other raw touch values (UTM content and term, ids, click ids, placement, device), first and latest touch side by
 * side when there's room, else stacked as label / value rows (a phone, or the narrow About column). A row the cards
 * already show on both sides is left out.
 */
function TrackingTouches({ fields, display, skip }: { fields: CustomFieldDef[]; display: Record<string, string>; skip: Set<string> }) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const shown = (k: string) => (skip.has(k) ? "" : (display[k] ?? ""));
  const rows = TOUCH_KEYS.filter((k) => (byKey.has(k) || byKey.has(firstKey(k))) && (shown(k) || shown(firstKey(k))));
  if (!rows.length) return null;
  return (
    <div className="@container" data-testid="tracking-touches">
      <div role="table" aria-label="UTMs and click ids" className="text-sm">
        <div role="row" className="hidden gap-x-3 pb-1 text-xs text-muted @md:grid @md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)]">
          <span role="columnheader" className="font-medium">Touch</span>
          <span role="columnheader" className="font-medium">First touch</span>
          <span role="columnheader" className="font-medium">Latest touch</span>
        </div>
        {rows.map((k) => (
          <div key={k} role="row" data-field={k} className="grid gap-x-3 gap-y-0.5 border-t border-line py-1.5 @md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)]">
            <span role="rowheader" className="text-muted @max-md:text-xs @max-md:font-medium">{byKey.get(k)?.label ?? k}</span>
            <TouchValue which="First touch" value={display[firstKey(k)] || "—"} />
            <TouchValue which="Latest touch" value={display[k] || "—"} />
          </div>
        ))}
      </div>
    </div>
  );
}

function TouchValue({ which, value }: { which: string; value: string }) {
  return (
    <span role="cell" className="grid min-w-0 grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 @md:block">
      <span className="text-muted @md:sr-only">{which}</span>
      <span className="min-w-0 text-ink [overflow-wrap:anywhere]" data-value>
        {value}
      </span>
    </span>
  );
}
