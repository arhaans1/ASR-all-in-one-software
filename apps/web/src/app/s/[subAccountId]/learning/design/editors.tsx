"use client";

import { PORTAL_FONTS } from "@asr/core/portal-look";
import {
  BACKGROUND_TYPES,
  checkThemeContrast,
  isDarkTheme,
  PATTERN_KINDS,
  PORTAL_PRESETS,
  PORTAL_THEME_PRESETS,
  PRESET_LABELS,
  THEME_COLOR_KEYS,
  themeCssVars,
  themeFontHrefs,
  type PortalThemeSpec,
  type ThemeColorKey,
} from "@asr/core/portal-theme";
import { DynamicIcon, type IconName } from "lucide-react/dynamic";
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from "lucide-react";
import { useId, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import type { ActionState } from "@/lib/actions";
import { Checkbox, Input, Label, Select, Textarea } from "@/components/ui";
import { MenuStyleEditor, useMenuEdits } from "./menu-style-editor";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/** Drops empty values so the strict shapes on the server see only what was filled in. */
function clean<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined)) as Partial<T>;
}

/** A form that sends `value` as JSON, with one Save button. */
function JsonForm({ action, value, children, label = "Save as draft", testId }: { action: Action; value: unknown; children?: ReactNode; label?: string; testId?: string }) {
  return (
    <ActionForm action={action} className="mt-4">
      <input type="hidden" name="json" value={JSON.stringify(value)} />
      {children}
      <div className="mt-3 flex justify-end">
        <SubmitButton>
          <span data-testid={testId}>{label}</span>
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

// ── Reorderable rows: drag on a pointer, arrow buttons on a keyboard ───────────────────────────────────────────────

function move<T>(list: T[], from: number, to: number) {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

function Rows<T>({ items, onChange, render, label, empty, add, max }: { items: T[]; onChange: (next: T[]) => void; render: (item: T, set: (patch: Partial<T>) => void, i: number) => ReactNode; label: (item: T, i: number) => string; empty: string; add?: () => T; max?: number }) {
  const [dragging, setDragging] = useState<number | null>(null);
  const onDrop = (e: DragEvent, i: number) => {
    e.preventDefault();
    if (dragging !== null) onChange(move(items, dragging, i));
    setDragging(null);
  };
  return (
    <div className="grid gap-3">
      {!items.length ? <p className="text-sm text-muted">{empty}</p> : null}
      <ol className="grid gap-3">
        {items.map((item, i) => (
          <li
            key={i}
            data-row
            draggable
            onDragStart={() => setDragging(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => onDrop(e, i)}
            onDragEnd={() => setDragging(null)}
            className={`rounded-xl border border-line bg-surface p-3 ${dragging === i ? "opacity-50" : ""}`}
          >
            <div className="mb-2 flex items-center gap-1">
              <GripVertical className="size-4 cursor-grab text-muted" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{label(item, i)}</span>
              <button type="button" aria-label={`Move ${label(item, i)} up`} disabled={i === 0} onClick={() => onChange(move(items, i, i - 1))} className="rounded p-1.5 text-muted hover:bg-black/5 disabled:opacity-30">
                <ArrowUp className="size-4" aria-hidden="true" />
              </button>
              <button type="button" aria-label={`Move ${label(item, i)} down`} disabled={i === items.length - 1} onClick={() => onChange(move(items, i, i + 1))} className="rounded p-1.5 text-muted hover:bg-black/5 disabled:opacity-30">
                <ArrowDown className="size-4" aria-hidden="true" />
              </button>
              <button type="button" aria-label={`Remove ${label(item, i)}`} onClick={() => onChange(items.filter((_, j) => j !== i))} className="rounded p-1.5 text-muted hover:bg-black/5 hover:text-danger">
                <Trash2 className="size-4" aria-hidden="true" />
              </button>
            </div>
            {render(item, (patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x))), i)}
          </li>
        ))}
      </ol>
      {add && (!max || items.length < max) ? (
        <button type="button" onClick={() => onChange([...items, add()])} className="inline-flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-[var(--brand)] hover:bg-black/5">
          <Plus className="size-4" aria-hidden="true" /> Add
        </button>
      ) : null}
    </div>
  );
}

function Text({ label, value, onChange, ...rest }: { label: string; value: string | undefined; onChange: (v: string) => void; placeholder?: string; maxLength?: number; type?: string }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...rest} />
    </div>
  );
}

/** A Lucide icon name with a preview of the icon. */
function IconField({ label = "Icon", value, onChange }: { label?: string; value: string | undefined; onChange: (v: string) => void }) {
  const name = (value ?? "").trim();
  const ok = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
  return (
    <div className="min-w-0">
      <Label hint={<a href="https://lucide.dev/icons" target="_blank" rel="noreferrer" className="underline">Lucide names</a>}>{label}</Label>
      <div className="flex items-center gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line" aria-hidden="true">
          {ok ? <DynamicIcon name={name as IconName} className="size-4" fallback={() => <span className="text-xs text-muted">?</span>} /> : null}
        </span>
        <Input aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value.toLowerCase())} placeholder="e.g. message-circle" maxLength={40} />
      </div>
    </div>
  );
}

// ── Theme ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const COLOR_LABELS: Record<ThemeColorKey, string> = {
  bg: "Page background",
  surface: "Cards",
  surfaceAlt: "Cards (alternate)",
  text: "Text",
  muted: "Secondary text",
  primary: "Main colour",
  primaryFg: "Text on main colour",
  primarySoft: "Soft main (active tab)",
  secondary: "Secondary buttons",
  secondaryFg: "Text on secondary",
  link: "Links",
  border: "Borders",
  success: "Success",
  warning: "Warning",
  danger: "Danger",
};

/**
 * The portal's one custom theme (docs/PORTAL-THEME.md): a preset to start from, every colour, the background, corner
 * radius and font, a live preview and contrast warnings; and the left and top menus' styling, which has its own Save
 * and only sends what changed. Saving keeps it as a draft until published.
 */
export function ThemeEditor({ action, menusAction, initial: { menus: savedMenus, ...initial } }: { action: Action; menusAction: Action; initial: PortalThemeSpec }) {
  // Without the menus: the server keeps them when the theme is saved.
  const [theme, setTheme] = useState<PortalThemeSpec>(initial);
  const menuEdits = useMenuEdits(savedMenus);
  const withMenus: PortalThemeSpec = { ...theme, menus: menuEdits.menus };
  const [confirm, setConfirm] = useState(false);
  const checks = checkThemeContrast(theme.colors);
  const failing = checks.filter((c) => !c.ok);
  const setColor = (k: ThemeColorKey, v: string) => setTheme((t) => ({ ...t, preset: "custom", colors: { ...t.colors, [k]: v } }));
  const bg = theme.background;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">Start from a preset</p>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Presets">
          {PORTAL_THEME_PRESETS.map((p) => {
            const spec = PORTAL_PRESETS[p];
            const on = theme.preset === p;
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={on}
                data-preset={p}
                onClick={() => setTheme(structuredClone(spec))}
                className={`overflow-hidden rounded-xl border text-left transition ${on ? "border-[var(--brand)] ring-2 ring-[var(--brand)]/30" : "border-line hover:border-black/30"}`}
              >
                <span className="flex h-12" style={{ background: spec.colors.bg }}>
                  <span className="m-2 flex-1 rounded-md" style={{ background: spec.colors.surface, border: `1px solid ${spec.colors.border}` }} />
                  <span className="my-3 mr-2 w-6 rounded" style={{ background: spec.colors.primary }} />
                </span>
                <span className="block px-2 py-1.5 text-xs font-medium text-ink">{PRESET_LABELS[p]}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {THEME_COLOR_KEYS.map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm text-ink">
              <input type="color" value={theme.colors[k]} onChange={(e) => setColor(k, e.target.value)} aria-label={COLOR_LABELS[k]} className="h-8 w-10 shrink-0 cursor-pointer rounded border border-line" />
              <span className="min-w-0">
                <span className="block truncate">{COLOR_LABELS[k]}</span>
                <span className="font-mono text-[11px] text-muted">{theme.colors[k]}</span>
              </span>
            </label>
          ))}
          {(["gold", "silver", "bronze"] as const).map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm text-ink">
              <input type="color" value={theme.colors.medal[k]} onChange={(e) => setTheme((t) => ({ ...t, preset: "custom", colors: { ...t.colors, medal: { ...t.colors.medal, [k]: e.target.value } } }))} aria-label={`Medal ${k}`} className="h-8 w-10 shrink-0 cursor-pointer rounded border border-line" />
              <span className="capitalize">Medal: {k}</span>
            </label>
          ))}
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="theme-bg">Background</Label>
            <Select
              id="theme-bg"
              value={bg.type}
              onChange={(e) => {
                const type = e.target.value as PortalThemeSpec["background"]["type"];
                setTheme((t) => ({
                  ...t,
                  background:
                    type === "gradient"
                      ? { type, gradient: { from: t.colors.bg, to: t.colors.primarySoft, angle: 180 } }
                      : type === "pattern"
                        ? { type, pattern: { kind: "dots", color: t.colors.muted, size: 20, opacity: 0.08 } }
                        : type === "image"
                          ? { type, imageUrl: "", tile: false }
                          : { type },
                }));
              }}
            >
              {BACKGROUND_TYPES.map((b) => (
                <option key={b} value={b}>{b === "flat" ? "Flat colour" : b === "gradient" ? "Gradient" : b === "pattern" ? "Pattern" : "Image"}</option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="theme-font">Font</Label>
            <Select id="theme-font" value={theme.font} onChange={(e) => setTheme((t) => ({ ...t, font: e.target.value as PortalThemeSpec["font"] }))}>
              {PORTAL_FONTS.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </Select>
          </div>
          {bg.type === "gradient" && bg.gradient ? (
            <div className="flex items-end gap-3 sm:col-span-2">
              <label className="text-sm">From <input type="color" value={bg.gradient.from} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, gradient: { ...bg.gradient!, from: e.target.value } } }))} className="ml-1 h-8 w-10 align-middle" /></label>
              <label className="text-sm">To <input type="color" value={bg.gradient.to} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, gradient: { ...bg.gradient!, to: e.target.value } } }))} className="ml-1 h-8 w-10 align-middle" /></label>
              <label className="text-sm">Angle <input type="number" min={0} max={360} value={bg.gradient.angle} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, gradient: { ...bg.gradient!, angle: Number(e.target.value) || 0 } } }))} className="ml-1 w-20 rounded border border-line px-2 py-1" /></label>
            </div>
          ) : null}
          {bg.type === "pattern" && bg.pattern ? (
            <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
              <label className="text-sm">Pattern{" "}
                <select value={bg.pattern.kind} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, pattern: { ...bg.pattern!, kind: e.target.value as never } } }))} className="ml-1 rounded border border-line px-2 py-1">
                  {PATTERN_KINDS.map((k) => (
                    <option key={k} value={k}>{k}</option>
                  ))}
                </select>
              </label>
              <label className="text-sm">Colour <input type="color" value={bg.pattern.color} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, pattern: { ...bg.pattern!, color: e.target.value } } }))} className="ml-1 h-8 w-10 align-middle" /></label>
              <label className="text-sm">Size <input type="number" min={8} max={64} value={bg.pattern.size} onChange={(e) => setTheme((t) => ({ ...t, background: { ...bg, pattern: { ...bg.pattern!, size: Number(e.target.value) || 20 } } }))} className="ml-1 w-20 rounded border border-line px-2 py-1" /></label>
            </div>
          ) : null}
          {bg.type === "image" ? (
            <div className="sm:col-span-2">
              <Text label="Background image (https://)" value={bg.imageUrl} onChange={(v) => setTheme((t) => ({ ...t, background: { ...bg, imageUrl: v } }))} placeholder="https://…" />
            </div>
          ) : null}
          <label className="text-sm text-ink">
            Card corners: {theme.radius.card}px
            <input type="range" min={12} max={16} value={theme.radius.card} onChange={(e) => setTheme((t) => ({ ...t, radius: { ...t.radius, card: Number(e.target.value) } }))} className="mt-1 block w-full" />
          </label>
          <label className="text-sm text-ink">
            Button corners: {theme.radius.control}px
            <input type="range" min={8} max={12} value={theme.radius.control} onChange={(e) => setTheme((t) => ({ ...t, radius: { ...t.radius, control: Number(e.target.value) } }))} className="mt-1 block w-full" />
          </label>
        </div>
        <div className="mt-5" data-contrast>
          <p className="text-sm font-medium text-ink">Readability</p>
          <ul className="mt-1 grid gap-1 text-sm">
            {checks.map((c) => (
              <li key={`${c.fg}-${c.bg}`} className={c.ok ? "text-muted" : "font-medium text-danger"} data-contrast-ok={c.ok ? "true" : "false"}>
                {c.ok ? "✓" : "⚠"} {c.what}: {c.ratio.toFixed(1)}:1 {c.ok ? "" : `(needs ${c.min}:1)`}
              </li>
            ))}
          </ul>
        </div>
        <JsonForm action={action} value={{ ...theme, background: theme.background.type === "image" ? clean({ ...theme.background }) : theme.background }} testId="save-theme">
          {failing.length ? <Checkbox name="confirm" label="Save anyway: I've checked these colours are readable enough" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> : null}
        </JsonForm>
        <MenuStyleEditor action={menusAction} theme={withMenus} saved={savedMenus} edits={menuEdits} />
      </div>
      <ThemePreview theme={withMenus} />
    </div>
  );
}

/** A small portal in the theme: top bar, left menu, a post card, the leaderboard and the phone's bottom tabs. */
function ThemePreview({ theme }: { theme: PortalThemeSpec }) {
  const c = theme.colors;
  return (
    <aside aria-label="Theme preview" className="xl:sticky xl:top-4 xl:self-start">
      {themeFontHrefs(theme).map((href) => (
        <link key={href} rel="stylesheet" href={href} />
      ))}
      <div
        data-portal-theme="custom"
        data-portal-dark={isDarkTheme(theme) ? "" : undefined}
        data-portal-canvas
        data-testid="theme-preview"
        className="overflow-hidden rounded-xl text-[13px] ring-1 ring-line"
        style={{ ...themeCssVars(theme), fontFamily: "var(--font-portal)", color: c.text } as CSSProperties}
      >
        <div className="flex items-center gap-2 border-b px-3 py-2" style={{ background: c.surface, borderColor: c.border }}>
          <span className="flex size-6 items-center justify-center rounded-md text-[11px] font-bold" style={{ background: c.primary, color: c.primaryFg }}>A</span>
          <span className="font-semibold">Academy</span>
          <div data-portal-menu="top" className="ml-auto min-w-0">
            <div className="portal-menu-strip flex items-center">
              {["Feed", "Courses", "Events"].map((t) => (
                <span key={t} aria-current={t === "Feed" ? "page" : undefined} className="portal-menu-item flex h-8 min-w-0 items-center rounded-full px-2.5">
                  <span className="portal-menu-label truncate">{t}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-[164px_minmax(0,1fr)] gap-2 p-2">
          <div data-portal-menu="left" className="min-w-0">
            <div className="portal-menu-card grid content-start gap-0.5 p-1.5">
              {(["Feed", "# General", "# Wins and celebrations", "Messages", "Members"] as const).map((t) => (
                <span key={t} aria-current={t === "# General" ? "page" : undefined} className={`portal-menu-item flex min-h-8 min-w-0 items-center px-2 ${t.startsWith("#") ? "portal-menu-sub ml-2" : ""}`} style={{ borderRadius: theme.radius.control }}>
                  <span className="portal-menu-label truncate">{t}</span>
                </span>
              ))}
              <span className="portal-menu-heading mt-2 px-2 tracking-wider uppercase">Groups</span>
              <span className="portal-menu-item flex min-h-8 min-w-0 items-center px-2">
                <span className="portal-menu-label truncate opacity-80">Inner circle 🔒</span>
              </span>
            </div>
          </div>
          <div className="grid gap-2">
            <div className="p-2.5" style={{ background: c.surface, border: `1px solid ${c.border}`, borderRadius: theme.radius.card }}>
              <p className="font-semibold">Welcome to the community</p>
              <p className="mt-0.5" style={{ color: c.muted }}>Say hello and share your <span style={{ color: c.link, textDecoration: "underline" }}>first win</span>.</p>
              <span className="mt-2 inline-block px-2.5 py-1 text-[11px] font-semibold" style={{ background: c.primary, color: c.primaryFg, borderRadius: theme.radius.control }}>Post</span>
              <span className="mt-2 ml-1.5 inline-block px-2.5 py-1 text-[11px] font-semibold" style={{ background: c.secondary, color: c.secondaryFg, borderRadius: theme.radius.control }}>Later</span>
            </div>
            <div className="p-2.5" style={{ background: c.surfaceAlt, border: `1px solid ${c.border}`, borderRadius: theme.radius.card }}>
              <p className="font-semibold">Leaderboard</p>
              {(["gold", "silver", "bronze"] as const).map((m, i) => (
                <p key={m} className="mt-1 flex items-center gap-1.5">
                  <span className="size-3 rounded-full" style={{ background: c.medal[m] }} /> Member {i + 1}
                </p>
              ))}
            </div>
          </div>
        </div>
        <div data-portal-menu="top" className="portal-menu-bar grid grid-cols-[repeat(5,auto)] border-t" style={{ borderColor: c.border }}>
          {["Feed", "Courses", "Events", "Leaderboard", "More"].map((t) => (
            <span key={t} aria-current={t === "Feed" ? "page" : undefined} className="portal-menu-item my-1 flex min-h-9 min-w-0 items-center justify-center rounded-xl">
              <span className="portal-menu-label max-w-full truncate">{t}</span>
            </span>
          ))}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">Top menu, left menu and, at the bottom, the tabs phones show.</p>
    </aside>
  );
}

// ── Menu tabs, sidebar links, promo ────────────────────────────────────────────────────────────────────────────────

type Tab = { label: string; url: string; icon?: string; new_tab?: boolean };
export function MenuTabsEditor({ action, initial }: { action: Action; initial: Tab[] }) {
  const [tabs, setTabs] = useState<Tab[]>(initial);
  return (
    <>
      <Rows
        items={tabs}
        onChange={setTabs}
        label={(t, i) => t.label || `Tab ${i + 1}`}
        empty="No extra tabs. Feed, Courses, Events and Leaderboard are always there."
        add={(): Tab => ({ label: "", url: "https://", new_tab: true })}
        max={12}
        render={(t, set) => (
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr_1fr]">
            <Text label="Label" value={t.label} onChange={(v) => set({ label: v })} maxLength={24} />
            <Text label="Link (https:// or /page)" value={t.url} onChange={(v) => set({ url: v })} />
            <IconField value={t.icon} onChange={(v) => set({ icon: v })} />
            <Checkbox label="Open in a new tab" checked={!!t.new_tab} onChange={(e) => set({ new_tab: e.target.checked })} />
          </div>
        )}
      />
      <JsonForm action={action} value={tabs.map((t) => clean(t))} testId="save-menu-tabs" />
    </>
  );
}

type Link = { id?: string; label: string; url: string; icon?: string; open_in_new_tab?: boolean };
export function SidebarLinksEditor({ action, initial }: { action: Action; initial: Link[] }) {
  const [links, setLinks] = useState<Link[]>(initial);
  return (
    <>
      <Rows
        items={links}
        onChange={setLinks}
        label={(l, i) => l.label || `Link ${i + 1}`}
        empty="No links yet."
        add={(): Link => ({ label: "", url: "https://", open_in_new_tab: true })}
        max={20}
        render={(l, set) => (
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr_1fr]">
            <Text label="Label" value={l.label} onChange={(v) => set({ label: v })} maxLength={40} />
            <Text label="Link (https:// or /page)" value={l.url} onChange={(v) => set({ url: v })} />
            <IconField value={l.icon} onChange={(v) => set({ icon: v })} />
            <Checkbox label="Open in a new tab" checked={!!l.open_in_new_tab} onChange={(e) => set({ open_in_new_tab: e.target.checked })} />
          </div>
        )}
      />
      <JsonForm action={action} value={links.map((l) => clean(l))} testId="save-sidebar-links" />
    </>
  );
}

type Promo = { enabled?: boolean; title: string; text?: string; image_url?: string; button_label?: string; button_url?: string };
export function PromoEditor({ action, initial }: { action: Action; initial: Promo | null }) {
  const [p, setP] = useState<Promo>(initial ?? { enabled: true, title: "" });
  const set = (patch: Partial<Promo>) => setP((x) => ({ ...x, ...patch }));
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Checkbox label="Show the promo card" checked={p.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} />
        <span />
        <Text label="Title" value={p.title} onChange={(v) => set({ title: v })} maxLength={60} />
        <Text label="Image (https://)" value={p.image_url} onChange={(v) => set({ image_url: v })} />
        <div className="sm:col-span-2">
          <Label htmlFor="promo-text">Text</Label>
          <Textarea id="promo-text" value={p.text ?? ""} onChange={(e) => set({ text: e.target.value })} maxLength={280} rows={2} />
        </div>
        <Text label="Button text" value={p.button_label} onChange={(v) => set({ button_label: v })} maxLength={30} />
        <Text label="Button link" value={p.button_url} onChange={(v) => set({ button_url: v })} />
      </div>
      <JsonForm action={action} value={p.title.trim() ? clean(p) : null} testId="save-promo" label={p.title.trim() ? "Save as draft" : "Remove the card (draft)"} />
    </>
  );
}

// ── Tiers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

type TierEdit = { id?: string; name: string; badge_label?: string; badge_color?: string; badge_icon?: string; badge_image_url?: string; description?: string; group_ids: string[]; course_ids: string[] };
const TIER_KEYS = ["id", "name", "badge_label", "badge_color", "badge_icon", "badge_image_url", "description", "group_ids", "course_ids"] as const;

/** A tier's badge as members see it. */
export function BadgePreview({ t }: { t: Pick<TierEdit, "name" | "badge_label" | "badge_color" | "badge_image_url"> }) {
  const color = t.badge_color || "#64748b";
  return (
    <span data-badge-preview className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${color}1f`, color, boxShadow: `inset 0 0 0 1px ${color}55` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {t.badge_image_url ? <img src={t.badge_image_url} alt="" className="size-3.5 rounded-full object-cover" /> : null}
      {t.badge_label || t.name || "Tier"}
    </span>
  );
}

export function TiersEditor({ action, initial, groups, courses }: { action: Action; initial: TierEdit[]; groups: { id: string; name: string }[]; courses: { id: string; title: string }[] }) {
  const [tiers, setTiers] = useState<TierEdit[]>(initial);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  return (
    <>
      <p className="mb-3 text-sm text-muted">Lowest first. Each tier includes everything the tiers above it in this list give; drag or use the arrows to reorder.</p>
      <Rows
        items={tiers}
        onChange={setTiers}
        label={(t, i) => `${i + 1}. ${t.name || "New tier"}`}
        empty="No tiers yet. Members get groups and courses the way they do today."
        add={(): TierEdit => ({ name: "", badge_color: "#6366f1", group_ids: [], course_ids: [] })}
        max={20}
        render={(t, set) => (
          <div className="grid gap-3" data-tier-row={t.name}>
            <div className="grid gap-3 sm:grid-cols-3">
              <Text label="Name" value={t.name} onChange={(v) => set({ name: v })} maxLength={60} />
              <Text label="Badge text" value={t.badge_label} onChange={(v) => set({ badge_label: v })} maxLength={24} placeholder={t.name} />
              <div>
                <Label>Badge colour</Label>
                <div className="flex items-center gap-2">
                  <input type="color" aria-label="Badge colour" value={t.badge_color || "#64748b"} onChange={(e) => set({ badge_color: e.target.value })} className="h-9 w-12 rounded border border-line" />
                  <BadgePreview t={t} />
                </div>
              </div>
              <Text label="Badge image (https://, optional)" value={t.badge_image_url} onChange={(v) => set({ badge_image_url: v })} />
              <div className="sm:col-span-2">
                <Text label="Description" value={t.description} onChange={(v) => set({ description: v })} maxLength={500} />
              </div>
            </div>
            <fieldset>
              <legend className="text-sm font-medium text-ink">Groups this tier adds</legend>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {groups.length ? groups.map((g) => <Checkbox key={g.id} label={g.name} checked={t.group_ids.includes(g.id)} onChange={(e) => set({ group_ids: toggle(t.group_ids, g.id, e.target.checked) })} />) : <span className="text-sm text-muted">No groups yet.</span>}
              </div>
            </fieldset>
            <fieldset>
              <legend className="text-sm font-medium text-ink">Courses this tier adds</legend>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {courses.length ? courses.map((c) => <Checkbox key={c.id} label={c.title} checked={t.course_ids.includes(c.id)} onChange={(e) => set({ course_ids: toggle(t.course_ids, c.id, e.target.checked) })} />) : <span className="text-sm text-muted">No courses yet.</span>}
              </div>
            </fieldset>
          </div>
        )}
      />
      <JsonForm action={action} value={tiers.map((t) => clean(Object.fromEntries(TIER_KEYS.map((k) => [k, t[k]]))))} testId="save-tiers" />
    </>
  );
}

// ── Channels ───────────────────────────────────────────────────────────────────────────────────────────────────────

type ChannelEdit = { id?: string; name: string; emoji?: string; icon?: string; description?: string; posting_rule: "all" | "tier" | "team"; post_tier_ids: string[]; read_only: boolean; read_only_note?: string; pinned_post_id?: string };
const CHANNEL_KEYS = ["id", "name", "emoji", "icon", "description", "posting_rule", "post_tier_ids", "read_only", "read_only_note", "pinned_post_id"] as const;

export function ChannelsEditor({ action, initial, tiers, posts }: { action: Action; initial: ChannelEdit[]; tiers: { id: string; name: string }[]; posts: Record<string, { id: string; label: string }[]> }) {
  const [channels, setChannels] = useState<ChannelEdit[]>(initial);
  return (
    <>
      <Rows
        items={channels}
        onChange={setChannels}
        label={(c, i) => c.name || `Channel ${i + 1}`}
        empty="No channels: posts go straight to the feed."
        add={(): ChannelEdit => ({ name: "", posting_rule: "all", post_tier_ids: [], read_only: false })}
        max={30}
        render={(c, set) => (
          <div className="grid gap-3 sm:grid-cols-2" data-channel-row={c.name}>
            <Text label="Name" value={c.name} onChange={(v) => set({ name: v })} maxLength={60} />
            <IconField value={c.icon} onChange={(v) => set({ icon: v })} />
            <div className="sm:col-span-2">
              <Label htmlFor={`ch-desc-${c.id ?? c.name}`} hint={`${(c.description ?? "").length}/300`}>Description</Label>
              <Textarea id={`ch-desc-${c.id ?? c.name}`} value={c.description ?? ""} onChange={(e) => set({ description: e.target.value })} maxLength={300} rows={2} />
            </div>
            <div>
              <Label htmlFor={`ch-rule-${c.id ?? c.name}`}>Who can post</Label>
              <Select id={`ch-rule-${c.id ?? c.name}`} value={c.posting_rule} onChange={(e) => set({ posting_rule: e.target.value as ChannelEdit["posting_rule"] })}>
                <option value="all">Everyone</option>
                <option value="tier" disabled={!tiers.length}>Some tiers</option>
                <option value="team">The team only</option>
              </Select>
            </div>
            <div>
              <Label htmlFor={`ch-pin-${c.id ?? c.name}`}>Pinned post</Label>
              <Select id={`ch-pin-${c.id ?? c.name}`} value={c.pinned_post_id ?? ""} onChange={(e) => set({ pinned_post_id: e.target.value || undefined })} disabled={!c.id || !posts[c.id]?.length}>
                <option value="">None</option>
                {(c.id ? (posts[c.id] ?? []) : []).map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </Select>
            </div>
            {c.posting_rule === "tier" ? (
              <fieldset className="sm:col-span-2">
                <legend className="text-sm font-medium text-ink">Tiers that can post</legend>
                <div className="mt-1 flex flex-wrap gap-x-4">
                  {tiers.map((t) => (
                    <Checkbox key={t.id} label={t.name} checked={c.post_tier_ids.includes(t.id)} onChange={(e) => set({ post_tier_ids: e.target.checked ? [...c.post_tier_ids, t.id] : c.post_tier_ids.filter((x) => x !== t.id) })} />
                  ))}
                </div>
              </fieldset>
            ) : null}
            <Checkbox label="Read-only (nobody posts or comments, the team included)" checked={c.read_only} onChange={(e) => set({ read_only: e.target.checked })} />
            {c.read_only ? <Text label="Note shown to members" value={c.read_only_note} onChange={(v) => set({ read_only_note: v })} maxLength={200} placeholder="Announcements from the team" /> : null}
          </div>
        )}
      />
      <JsonForm action={action} value={channels.map((c) => clean(Object.fromEntries(CHANNEL_KEYS.map((k) => [k, c[k]]))))} testId="save-channels" />
    </>
  );
}

// ── Upgrade page ───────────────────────────────────────────────────────────────────────────────────────────────────

type Inside = { icon?: string; title: string; text?: string };
type Story = { name: string; quote: string; result?: string; photo_url?: string };
type Cta = { label: string; type: "checkout" | "booking" | "whatsapp"; product_id?: string; calendar_id?: string; whatsapp_number?: string; whatsapp_message?: string; url?: string };
export type UpgradeEdit = {
  hero: { eyebrow?: string; title: string; subtitle?: string; image_url?: string };
  inside: Inside[];
  inside_title?: string;
  video?: { url: string; title?: string };
  stories: Story[];
  stories_title?: string;
  cta: Cta;
  note?: string;
};

export function UpgradePageEditor({ action, initial, html, css, products, calendars }: { action: Action; initial: UpgradeEdit; html: string; css: string; products: { id: string; name: string }[]; calendars: { id: string; name: string }[] }) {
  const [c, setC] = useState<UpgradeEdit>(initial);
  const hero = (patch: Partial<UpgradeEdit["hero"]>) => setC((x) => ({ ...x, hero: { ...x.hero, ...patch } }));
  const cta = (patch: Partial<Cta>) => setC((x) => ({ ...x, cta: { ...x.cta, ...patch } }));
  const value = clean({
    hero: clean(c.hero),
    inside: c.inside.map((i) => clean(i)),
    inside_title: c.inside_title,
    video: c.video?.url ? clean(c.video) : undefined,
    stories: c.stories.map((s) => clean(s)),
    stories_title: c.stories_title,
    cta: clean(c.cta),
    note: c.note,
  });
  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="json" value={JSON.stringify(value)} />
      <section className="grid gap-3 sm:grid-cols-2">
        <Text label="Line above the headline" value={c.hero.eyebrow} onChange={(v) => hero({ eyebrow: v })} maxLength={60} />
        <Text label="Headline" value={c.hero.title} onChange={(v) => hero({ title: v })} maxLength={140} />
        <div className="sm:col-span-2">
          <Label htmlFor="up-sub">Text under the headline</Label>
          <Textarea id="up-sub" value={c.hero.subtitle ?? ""} onChange={(e) => hero({ subtitle: e.target.value })} maxLength={400} rows={2} />
        </div>
        <Text label="Hero image (https://)" value={c.hero.image_url} onChange={(v) => hero({ image_url: v })} />
      </section>
      <section>
        <Text label="What's inside: heading" value={c.inside_title} onChange={(v) => setC((x) => ({ ...x, inside_title: v }))} maxLength={80} />
        <div className="mt-3">
          <Rows
            items={c.inside}
            onChange={(inside) => setC((x) => ({ ...x, inside }))}
            label={(i, n) => i.title || `Card ${n + 1}`}
            empty="No cards."
            add={(): Inside => ({ title: "" })}
            max={9}
            render={(i, set) => (
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr]">
                <IconField value={i.icon} onChange={(v) => set({ icon: v })} />
                <Text label="Title" value={i.title} onChange={(v) => set({ title: v })} maxLength={80} />
                <Text label="Text" value={i.text} onChange={(v) => set({ text: v })} maxLength={300} />
              </div>
            )}
          />
        </div>
      </section>
      <section className="grid gap-3 sm:grid-cols-2">
        <Text label="Video (YouTube, Vimeo or Bunny link)" value={c.video?.url} onChange={(v) => setC((x) => ({ ...x, video: { ...x.video, url: v } }))} />
        <Text label="Video title" value={c.video?.title} onChange={(v) => setC((x) => ({ ...x, video: { url: x.video?.url ?? "", title: v } }))} maxLength={120} />
      </section>
      <section>
        <Text label="Member stories: heading" value={c.stories_title} onChange={(v) => setC((x) => ({ ...x, stories_title: v }))} maxLength={80} />
        <div className="mt-3">
          <Rows
            items={c.stories}
            onChange={(stories) => setC((x) => ({ ...x, stories }))}
            label={(s, n) => s.name || `Story ${n + 1}`}
            empty="No stories."
            add={(): Story => ({ name: "", quote: "" })}
            max={6}
            render={(s, set) => (
              <div className="grid gap-3 sm:grid-cols-2">
                <Text label="Name" value={s.name} onChange={(v) => set({ name: v })} maxLength={60} />
                <Text label="Result (optional)" value={s.result} onChange={(v) => set({ result: v })} maxLength={80} />
                <div className="sm:col-span-2">
                  <Label>What they said</Label>
                  <Textarea aria-label="What they said" value={s.quote} onChange={(e) => set({ quote: e.target.value })} maxLength={600} rows={2} />
                </div>
                <Text label="Photo (https://)" value={s.photo_url} onChange={(v) => set({ photo_url: v })} />
              </div>
            )}
          />
        </div>
      </section>
      <section className="grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-2">
        <p className="text-sm font-medium text-ink sm:col-span-2">The button</p>
        <Text label="Button text" value={c.cta.label} onChange={(v) => cta({ label: v })} maxLength={40} />
        <div>
          <Label htmlFor="up-cta-type">What it does</Label>
          <Select id="up-cta-type" value={c.cta.type} onChange={(e) => cta({ type: e.target.value as Cta["type"] })}>
            <option value="checkout">Opens the checkout</option>
            <option value="booking">Opens a booking page</option>
            <option value="whatsapp">Opens WhatsApp</option>
          </Select>
        </div>
        {c.cta.type === "checkout" ? (
          <div>
            <Label htmlFor="up-product">Product</Label>
            <Select id="up-product" value={c.cta.product_id ?? ""} onChange={(e) => cta({ product_id: e.target.value || undefined })}>
              <option value="">Pick a product</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </div>
        ) : c.cta.type === "booking" ? (
          <div>
            <Label htmlFor="up-calendar">Calendar</Label>
            <Select id="up-calendar" value={c.cta.calendar_id ?? ""} onChange={(e) => cta({ calendar_id: e.target.value || undefined })}>
              <option value="">Pick a calendar</option>
              {calendars.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </div>
        ) : (
          <>
            <Text label="WhatsApp number (country code, digits)" value={c.cta.whatsapp_number} onChange={(v) => cta({ whatsapp_number: v })} placeholder="919876543210" />
            <Text label="Message" value={c.cta.whatsapp_message} onChange={(v) => cta({ whatsapp_message: v })} maxLength={500} />
          </>
        )}
        <Text label="Line under the button" value={c.note} onChange={(v) => setC((x) => ({ ...x, note: v }))} maxLength={160} placeholder="Instant access. Cancel anytime." />
      </section>
      <details className="rounded-xl border border-line p-3">
        <summary className="cursor-pointer text-sm font-medium text-ink">Your own HTML and CSS (advanced)</summary>
        <p className="mt-2 text-sm text-muted">Shown in place of the cards and stories. Scripts, forms, iframes and outside styles are removed.</p>
        <Label htmlFor="up-html">HTML</Label>
        <Textarea id="up-html" name="html" defaultValue={html} rows={6} className="font-mono text-xs" />
        <Label htmlFor="up-css">CSS</Label>
        <Textarea id="up-css" name="css" defaultValue={css} rows={4} className="font-mono text-xs" />
      </details>
      <div className="flex justify-end">
        <SubmitButton>
          <span data-testid="save-upgrade">Save as draft</span>
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
