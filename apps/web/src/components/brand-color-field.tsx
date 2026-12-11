"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { Label } from "./ui/form";

const SWATCHES = ["#2563eb", "#4f46e5", "#0891b2", "#0f766e", "#16a34a", "#c2410c", "#dc2626", "#be185d", "#7c3aed", "#18181b"];

/** Colour picker + hex box with a live preview of a button in that colour. */
export function BrandColorField({ defaultValue }: { defaultValue: string }) {
  const [color, setColor] = useState(defaultValue.toLowerCase());
  const valid = /^#[0-9a-fA-F]{6}$/.test(color);
  return (
    <div>
      <Label htmlFor="brand-hex">Brand colour</Label>
      <div className="flex flex-wrap gap-2">
        {SWATCHES.map((s) => (
          <button
            key={s}
            type="button"
            aria-label={`Use ${s}`}
            onClick={() => setColor(s)}
            className="flex size-8 items-center justify-center rounded-full ring-offset-2 ring-offset-surface transition hover:scale-110"
            style={{ background: s, boxShadow: color === s ? `0 0 0 2px var(--surface), 0 0 0 4px ${s}` : undefined }}
          >
            {color === s ? <Check className="size-4 text-white" /> : null}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="color"
          aria-label="Pick a custom colour"
          value={valid ? color : "#2563eb"}
          onChange={(e) => setColor(e.target.value)}
          className="h-9 w-11 cursor-pointer rounded-lg border border-line bg-surface p-1"
        />
        <input
          id="brand-hex"
          name="primaryColor"
          value={color}
          onChange={(e) => setColor(e.target.value.trim())}
          maxLength={7}
          aria-label="Brand colour hex code"
          className="h-9 w-28 rounded-lg border border-line bg-surface px-3 font-mono text-sm uppercase shadow-xs outline-none focus:border-brand"
        />
        <span className="ml-auto inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium text-white shadow-xs" style={{ background: valid ? color : "#a1a1aa" }}>
          Button preview
        </span>
      </div>
    </div>
  );
}
