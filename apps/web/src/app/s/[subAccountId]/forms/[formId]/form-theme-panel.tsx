"use client";

import { cleanShadow, FORM_FONTS, type FormTheme } from "@asr/core/form-theme";
import { RotateCcw } from "lucide-react";
import { useId } from "react";
import { Card, CardBody, CardHeader, Input, Label, Select } from "@/components/ui";

type ColorKey = "background" | "card" | "text" | "inputBg" | "inputBorder" | "inputText" | "buttonBg" | "buttonText" | "buttonBorder";

const COLORS: { key: ColorKey; label: string; hint?: string }[] = [
  { key: "background", label: "Background", hint: "behind the form: the pop-up box, the hosted page" },
  { key: "card", label: "Card", hint: "a panel around the fields" },
  { key: "text", label: "Labels and text" },
  { key: "inputBg", label: "Input background" },
  { key: "inputBorder", label: "Input border" },
  { key: "inputText", label: "Input text" },
  { key: "buttonBg", label: "Button background", hint: "instead of the button colour" },
  { key: "buttonText", label: "Button text" },
  { key: "buttonBorder", label: "Button border" },
];

const SHADOWS = { soft: "0 4px 12px #0000001f", strong: "0 12px 24px -6px #00000066" } as const;

/** A colour input wants #rrggbb: expand #rgb and drop alpha. */
function forPicker(v: string | undefined, fallback: string): string {
  if (!v || v === "transparent") return fallback;
  let h = v.slice(1);
  if (h.length <= 4) h = [...h.slice(0, 3)].map((x) => x + x).join("");
  return `#${h.slice(0, 6)}`;
}

/** The form's look (docs/FORMS.md "Design"). Empty settings follow the light or dark style, or the page with "Match page". */
export function FormThemePanel({ theme, onChange }: { theme: FormTheme; onChange: (next: FormTheme) => void }) {
  const id = useId();
  const set = (patch: Partial<FormTheme>) => {
    const next = { ...theme, ...patch } as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
    onChange(next as FormTheme);
  };
  const shadowChoice = theme.buttonShadow === undefined ? "" : theme.buttonShadow === "none" ? "none" : theme.buttonShadow === SHADOWS.soft ? "soft" : theme.buttonShadow === SHADOWS.strong ? "strong" : "custom";
  return (
    <Card>
      <CardHeader title="Theme" description="How the form looks on its link, in pop-ups and embeds, and on your pages. It never follows the app's dark mode." />
      <CardBody className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-preset`}>Style</Label>
            <Select id={`${id}-preset`} value={theme.preset} onChange={(e) => set({ preset: e.target.value === "dark" ? "dark" : "light" })}>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </div>
          <label className="flex items-start gap-2 self-end pb-2 text-sm text-ink">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={theme.matchPage} onChange={(e) => set({ matchPage: e.target.checked })} />
            <span>
              Match page
              <span className="block text-xs text-muted">Take the colours, font and main button of the page the form is on (your funnel pages, or any website with the forms script).</span>
            </span>
          </label>
        </div>

        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {COLORS.map((c) => {
            const value = theme[c.key];
            return (
              <div key={c.key} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-1.5">
                <label htmlFor={`${id}-${c.key}`} className="min-w-0 text-sm text-ink" title={c.hint}>
                  {c.label}
                  <span className="block truncate text-xs text-muted">{value ?? (theme.matchPage ? "from the page" : "auto")}</span>
                </label>
                <span className="flex shrink-0 items-center gap-1">
                  <input
                    id={`${id}-${c.key}`}
                    type="color"
                    aria-label={`${c.label} colour`}
                    value={forPicker(value, theme.preset === "dark" ? "#18181b" : "#ffffff")}
                    onChange={(e) => set({ [c.key]: e.target.value.toLowerCase() })}
                    className="h-7 w-9 cursor-pointer rounded border border-line"
                  />
                  <button
                    type="button"
                    aria-label={`Reset ${c.label.toLowerCase()}`}
                    title="Back to auto"
                    disabled={value === undefined}
                    onClick={() => set({ [c.key]: undefined })}
                    className="rounded p-1 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30"
                  >
                    <RotateCcw className="size-3.5" />
                  </button>
                </span>
              </div>
            );
          })}
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <Label htmlFor={`${id}-font`} hint="Google Fonts">Font</Label>
            <Input
              id={`${id}-font`}
              list={`${id}-fonts`}
              value={theme.font ?? ""}
              placeholder={theme.matchPage ? "From the page" : "Default"}
              onChange={(e) => set({ font: e.target.value.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 40) || undefined })}
            />
            <datalist id={`${id}-fonts`}>
              {FORM_FONTS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
          <div>
            <Label htmlFor={`${id}-radius`} hint="px">Corners</Label>
            <Input
              id={`${id}-radius`}
              type="number"
              min={0}
              max={40}
              value={theme.radius ?? ""}
              placeholder="Auto"
              onChange={(e) => set({ radius: e.target.value === "" ? undefined : Math.max(0, Math.min(40, Math.round(Number(e.target.value) || 0))) })}
            />
          </div>
          <div>
            <Label htmlFor={`${id}-shadow`}>Button shadow</Label>
            <Select
              id={`${id}-shadow`}
              value={shadowChoice}
              onChange={(e) => {
                const v = e.target.value;
                set({ buttonShadow: v === "" ? undefined : v === "none" ? "none" : v === "soft" ? SHADOWS.soft : v === "strong" ? SHADOWS.strong : (theme.buttonShadow ?? SHADOWS.soft) });
              }}
            >
              <option value="">{theme.matchPage ? "From the page" : "Auto"}</option>
              <option value="none">None</option>
              <option value="soft">Soft</option>
              <option value="strong">Strong</option>
              <option value="custom">Custom…</option>
            </Select>
          </div>
        </div>
        {shadowChoice === "custom" ? (
          <div>
            <Label htmlFor={`${id}-shadow-css`} hint="lengths and colours only">Custom shadow</Label>
            <Input
              id={`${id}-shadow-css`}
              defaultValue={theme.buttonShadow}
              placeholder="3px 4px 0 #8a5600"
              className="font-mono text-xs"
              onBlur={(e) => {
                const v = cleanShadow(e.target.value);
                if (v) set({ buttonShadow: v });
              }}
            />
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
