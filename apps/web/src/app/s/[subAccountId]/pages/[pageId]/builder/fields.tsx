"use client";

import { Monitor, RotateCcw, Smartphone, Tablet } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/** Which devices change a field from the one above (desktop → tablet → phone). */
export type Overrides = { tablet: boolean; mobile: boolean };

const inputCls =
  "h-8 w-full min-w-0 rounded-md border border-line bg-surface px-2 text-sm text-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-50";

/** A labelled row; shows which devices override it, and a reset for the device being edited. */
export function Field({
  label,
  htmlFor,
  overrides,
  onReset,
  children,
  hint,
}: {
  label: string;
  htmlFor?: string;
  overrides?: Overrides;
  /** Shown when the device being edited has its own value: puts the field back to the bigger screen's. */
  onReset?: () => void;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <label htmlFor={htmlFor} className="text-xs font-medium text-muted">
          {label}
        </label>
        {overrides?.tablet ? <Tablet className="size-3 text-brand" aria-label="Changed on tablets" /> : null}
        {overrides?.mobile ? <Smartphone className="size-3 text-brand" aria-label="Changed on phones" /> : null}
        {onReset ? (
          <button type="button" onClick={onReset} className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-muted hover:text-ink" title="Use the bigger screen's value">
            <RotateCcw className="size-3" /> Reset
          </button>
        ) : null}
      </div>
      {children}
      {hint ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

/** A text box that saves as you type (the editor merges typing into one undo step). */
export function TextInput({ id, value, onChange, placeholder, type = "text", multiline }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; multiline?: boolean }) {
  if (multiline) {
    return <textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={3} className={cn(inputCls, "h-auto py-1.5")} />;
  }
  return <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={inputCls} />;
}

/** A number box; empty clears the value (null). Keeps what's typed until it's a number. */
export function NumberInput({ id, value, onChange, min, max, step, placeholder, unit }: { id?: string; value: number | undefined; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; placeholder?: string; unit?: string }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => setText(value === undefined ? "" : String(value)), [value]);
  return (
    <div className="relative">
      <input
        id={id}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          const raw = e.target.value.trim();
          if (raw === "") return onChange(null);
          const n = Number(raw);
          if (!Number.isFinite(n)) return;
          onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)));
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          const n = (Number(text) || 0) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : (step ?? 1));
          onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, Math.round(n * 100) / 100)));
        }}
        className={cn(inputCls, unit && "pr-7")}
      />
      {unit ? <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] text-muted">{unit}</span> : null}
    </div>
  );
}

export function SelectInput<T extends string>({ id, value, options, onChange, empty }: { id?: string; value: T | undefined; options: readonly (readonly [T, string])[]; onChange: (v: T | null) => void; empty?: string }) {
  return (
    <select id={id} value={value ?? ""} onChange={(e) => onChange((e.target.value || null) as T | null)} className={inputCls}>
      {empty !== undefined ? <option value="">{empty}</option> : null}
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** Buttons for a few choices (alignment, sizes). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T | undefined; options: readonly (readonly [T, ReactNode, string])[]; onChange: (v: T | null) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-md border border-line bg-surface p-0.5">
      {options.map(([v, icon, title]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          title={title}
          onClick={() => onChange(value === v ? null : v)}
          className={cn("flex h-7 flex-1 items-center justify-center rounded text-xs text-muted hover:text-ink [&_svg]:size-3.5", value === v && "bg-brand-soft text-brand")}
        >
          {icon}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ id, label, checked, onChange }: { id?: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center justify-between gap-2 text-sm text-ink">
      {label}
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--brand)]" />
    </label>
  );
}

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** A colour: picker, hex box, the brand colour and the brand kit's colours. Empty clears it. */
export function ColorInput({ id, value, onChange, swatches = [] }: { id?: string; value: string | undefined; onChange: (v: string | null) => void; swatches?: string[] }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const shown = value && HEX.test(value) ? value.slice(0, 7) : "#ffffff";
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <input type="color" aria-label="Pick a colour" value={shown} onChange={(e) => onChange(e.target.value)} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-line bg-transparent" />
        <input
          id={id}
          value={text}
          placeholder="none"
          onChange={(e) => {
            const v = e.target.value.trim();
            setText(v);
            if (v === "") onChange(null);
            else if (HEX.test(v) || v === "brand" || v === "transparent") onChange(v.toLowerCase());
          }}
          className={inputCls}
        />
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" onClick={() => onChange("brand")} className={cn("h-5 rounded-full border border-line px-1.5 text-[10px] text-muted hover:text-ink", value === "brand" && "ring-2 ring-brand")}>
          Brand
        </button>
        {swatches.map((c) => (
          <button key={c} type="button" title={c} aria-label={`Use ${c}`} onClick={() => onChange(c.toLowerCase())} className={cn("size-5 rounded-full border border-line", value === c.toLowerCase() && "ring-2 ring-ink ring-offset-1")} style={{ background: c }} />
        ))}
      </div>
    </div>
  );
}

/** Four sides (padding / margin): top, right, bottom, left. */
export function BoxInput({ value, onChange, label, min = 0 }: { value: number[] | undefined; onChange: (v: number[] | null) => void; label: string; min?: number }) {
  const sides = ["Top", "Right", "Bottom", "Left"];
  const v = value ?? [];
  return (
    <div className="grid grid-cols-4 gap-1" aria-label={label}>
      {sides.map((s, i) => (
        <div key={s} className="text-center">
          <NumberInput
            value={v[i]}
            min={min}
            max={600}
            onChange={(n) => {
              const next = [0, 1, 2, 3].map((j) => (j === i ? (n ?? 0) : (v[j] ?? 0)));
              onChange(next.every((x) => x === 0) && n === null ? null : next);
            }}
          />
          <span className="text-[10px] text-muted">{s}</span>
        </div>
      ))}
    </div>
  );
}

export function Group({ title, children, defaultOpen = true }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group border-b border-line px-3 py-2.5 last:border-b-0">
      <summary className="cursor-pointer list-none text-xs font-semibold tracking-wide text-ink uppercase select-none">{title}</summary>
      <div className="mt-2.5 space-y-3">{children}</div>
    </details>
  );
}

export const DEVICE_ICONS = { desktop: Monitor, tablet: Tablet, mobile: Smartphone } as const;
