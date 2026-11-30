"use client";

import { useState } from "react";

const SWATCHES = ["#2563eb", "#7c3aed", "#0f766e", "#b91c1c", "#c2410c", "#be185d", "#1e293b"];

/** Colour picker + hex box with a live preview of a button in that colour. */
export function BrandColorField({ defaultValue }: { defaultValue: string }) {
  const [color, setColor] = useState(defaultValue);
  const valid = /^#[0-9a-fA-F]{6}$/.test(color);
  return (
    <div className="text-sm">
      <span className="mb-1 block font-medium">Brand colour</span>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="color"
          aria-label="Pick brand colour"
          value={valid ? color : "#2563eb"}
          onChange={(e) => setColor(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded border border-line bg-surface"
        />
        <input
          name="primaryColor"
          value={color}
          onChange={(e) => setColor(e.target.value.trim())}
          maxLength={7}
          aria-label="Brand colour hex code"
          className="w-28 rounded-md border border-line bg-surface px-3 py-2 font-mono"
        />
        <span
          className="rounded-md px-3 py-2 font-medium text-white"
          style={{ background: valid ? color : "#94a3b8" }}
        >
          Preview button
        </span>
      </div>
      <div className="mt-2 flex gap-1.5">
        {SWATCHES.map((s) => (
          <button
            key={s}
            type="button"
            aria-label={`Use ${s}`}
            onClick={() => setColor(s)}
            className="h-6 w-6 rounded-full ring-1 ring-line"
            style={{ background: s }}
          />
        ))}
      </div>
    </div>
  );
}
