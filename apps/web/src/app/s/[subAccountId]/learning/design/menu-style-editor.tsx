"use client";

import { PORTAL_FONTS, type PortalFont } from "@asr/core/portal-look";
import {
  checkMenuContrast,
  MENU_FIELDS,
  MENU_KEYS,
  MENU_LABELS,
  MENU_LIMITS,
  menuDefaults,
  mergeMenus,
  resolveMenus,
  type MenuField,
  type MenuKey,
  type MenusPatch,
  type PortalThemeSpec,
  type ThemeMenus,
} from "@asr/core/portal-theme";
import { RotateCcw } from "lucide-react";
import { useId, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Checkbox, Label, Select } from "@/components/ui";
import type { ActionState } from "@/lib/actions";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The menu styling being edited: the saved styling and the changes on top of it. Only the changes are sent, so saving
 * here never puts back something changed meanwhile elsewhere (another tab, or an AI tool over MCP).
 */
export function useMenuEdits(saved: ThemeMenus | undefined) {
  const [edits, setEdits] = useState<MenusPatch>({});
  const patch: MenusPatch = {};
  for (const menu of MENU_KEYS) {
    const changed = Object.fromEntries(Object.entries(edits[menu] ?? {}).filter(([k, v]) => (saved?.[menu]?.[k as MenuField] ?? null) !== v));
    if (Object.keys(changed).length) patch[menu] = changed;
  }
  return {
    menus: mergeMenus(saved, patch).menus,
    patch,
    dirty: Object.keys(patch).length > 0,
    set: (menu: MenuKey, change: NonNullable<MenusPatch[MenuKey]>) => setEdits((e) => ({ ...e, [menu]: { ...e[menu], ...change } })),
    clear: (menu?: MenuKey) => setEdits((e) => (menu ? { ...e, [menu]: undefined } : {})),
  };
}
export type MenuEdits = ReturnType<typeof useMenuEdits>;

/** Left menu and top menu (docs/PORTAL-THEME.md "Menu styling"). `theme` is the theme being edited, with these menus. */
export function MenuStyleEditor({ action, theme, saved, edits }: { action: Action; theme: PortalThemeSpec; saved: ThemeMenus | undefined; edits: MenuEdits }) {
  const failing = checkMenuContrast(theme).filter((c) => !c.ok);
  return (
    <section data-menu-style className="mt-8 border-t border-line pt-6" aria-label="Menu styling">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-ink">Menu styling</h3>
          <p className="mt-0.5 text-sm text-muted">Anything you don&apos;t change follows the theme and stays readable on it. Saved apart from the colours above, in the same draft.</p>
        </div>
        <Reset action={action} what="both menus" patch={{ left: null, top: null }} disabled={!saved && !edits.dirty} onDone={() => edits.clear()} testId="reset-menus" />
      </div>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        {MENU_KEYS.map((menu) => (
          <MenuFields key={menu} menu={menu} theme={theme} edits={edits} action={action} saved={saved} />
        ))}
      </div>
      {failing.length ? (
        <ul role="alert" data-menu-contrast-warning className="mt-4 grid gap-1 rounded-lg bg-danger/10 px-3 py-2 text-sm font-medium text-danger">
          {failing.map((c) => (
            <li key={`${c.menu}-${c.pair}`}>⚠ Hard to read. {c.what}: {c.ratio.toFixed(1)}:1 (needs {c.min}:1)</li>
          ))}
        </ul>
      ) : null}
      <ActionForm action={action} className="mt-4">
        <input type="hidden" name="json" value={JSON.stringify(edits.patch)} />
        <div className="flex justify-end">
          <SubmitButton disabled={!edits.dirty}>
            <span data-testid="save-menus">Save menu styling as draft</span>
          </SubmitButton>
        </div>
      </ActionForm>
    </section>
  );
}

/** One click: puts a menu (or both) back to the defaults, saved in the draft at once. */
function Reset({ action, what, patch, disabled, onDone, testId }: { action: Action; what: string; patch: MenusPatch; disabled: boolean; onDone: () => void; testId: string }) {
  return (
    <ActionForm action={action} onSuccess={onDone}>
      <input type="hidden" name="json" value={JSON.stringify(patch)} />
      <SubmitButton variant="secondary" size="sm" disabled={disabled} aria-label={`Reset ${what} to defaults`}>
        <RotateCcw className="size-3.5" aria-hidden="true" /> <span data-testid={testId}>Reset to defaults</span>
      </SubmitButton>
    </ActionForm>
  );
}

function MenuFields({ menu, theme, edits, action, saved }: { menu: MenuKey; theme: PortalThemeSpec; edits: MenuEdits; action: Action; saved: ThemeMenus | undefined }) {
  const id = useId();
  const look = resolveMenus(theme)[menu];
  const defaults = menuDefaults(theme)[menu];
  const own = theme.menus?.[menu];
  const limits = MENU_LIMITS[menu];
  const set = edits.set.bind(null, menu);
  const color = (field: "backgroundColor" | "color" | "activeBackground" | "activeColor", label: string) => (
    <div className="flex min-w-0 items-center gap-2 text-sm text-ink">
      <input id={`${id}-${field}`} type="color" value={look[field]} onChange={(e) => set({ [field]: e.target.value })} data-menu-field={field} className="h-8 w-10 shrink-0 cursor-pointer rounded border border-line" />
      <div className="min-w-0">
        <label htmlFor={`${id}-${field}`} className="block">{label}</label>
        {own?.[field] === undefined ? (
          <span className="text-[11px] text-muted">From the theme</span>
        ) : (
          <button type="button" onClick={() => set({ [field]: null })} aria-label={`${label}: use the theme's colour`} className="text-[11px] text-muted underline hover:text-ink">
            {look[field]} · use the theme&apos;s
          </button>
        )}
      </div>
    </div>
  );
  const range = (field: "size" | "radius", label: string) => (
    <label className="text-sm text-ink">
      {label}: {look[field]}px
      <input type="range" min={limits[field].min} max={limits[field].max} value={look[field]} onChange={(e) => set({ [field]: Number(e.target.value) })} data-menu-field={field} className="mt-1 block w-full" />
    </label>
  );
  const toggle = (field: "background" | "bold" | "italic" | "underline", label: string) => <Checkbox name={`${menu}-${field}`} label={label} checked={look[field]} onChange={(e) => set({ [field]: e.target.checked })} />;
  return (
    <fieldset data-menu-fields={menu} className="min-w-0 rounded-xl border border-line p-4">
      <legend className="sr-only">{MENU_LABELS[menu]}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 whitespace-nowrap text-sm font-semibold text-ink" aria-hidden="true">{MENU_LABELS[menu]}</p>
        <Reset action={action} what={`the ${MENU_LABELS[menu].toLowerCase()}`} patch={{ [menu]: null }} disabled={!saved?.[menu] && !MENU_FIELDS.some((f) => own?.[f] !== undefined)} onDone={() => edits.clear(menu)} testId={`reset-menu-${menu}`} />
      </div>
      <p className="mt-2 text-xs text-muted">{menu === "left" ? "Feed and its channels, Messages, Members and groups. A drawer on phones." : "Feed, Courses, Events, Leaderboard and your menu tabs. The bottom tabs on phones, where text is smaller."}</p>
      <div className="mt-3 grid gap-3">
        {toggle("background", menu === "left" ? "Show a card behind the menu" : "Show a box behind the tabs")}
        {look.background ? (
          <>
            {color("backgroundColor", "Background")}
            {range("radius", "Background corners")}
          </>
        ) : null}
        <div>
          <Label htmlFor={`${id}-font`}>Font</Label>
          <Select id={`${id}-font`} value={own?.font ?? ""} onChange={(e) => set({ font: (e.target.value || null) as PortalFont | null })} data-menu-field="font">
            <option value="">Theme&apos;s font ({defaults.font})</option>
            {PORTAL_FONTS.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </Select>
        </div>
        {range("size", "Text size")}
        {color("color", "Text")}
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {toggle("bold", "Bold")}
          {toggle("italic", "Italic")}
          {toggle("underline", "Underline")}
        </div>
        <p className="text-xs font-medium text-muted">The current page</p>
        <div className="grid gap-3">
          {color("activeBackground", "Highlight")}
          {color("activeColor", "Highlighted text")}
        </div>
      </div>
    </fieldset>
  );
}
