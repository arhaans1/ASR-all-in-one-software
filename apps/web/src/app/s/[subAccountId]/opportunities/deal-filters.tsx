"use client";

import { DEAL_ADDED_DAYS, dealFilterCount, type DealFilter } from "@asr/core/deal-filter";
import { X } from "lucide-react";
import { Button, Input, Select } from "@/components/ui";

type Options = { owners: string[]; noOwner: boolean; tags: string[]; sources: string[]; noSource: boolean };

const number = (v: string) => {
  const n = Number(v.replace(/,/g, ""));
  return v.trim() === "" || !Number.isFinite(n) ? undefined : n;
};

/**
 * The filter row above the board and the list (docs/CONTACTS.md "Deal filters"): owner, contact tag, source, value
 * range and when the deal was added. It narrows the deals on screen; the stage totals and the count follow.
 */
export function DealFilters({ value, onChange, options }: { value: DealFilter; onChange: (f: DealFilter) => void; options: Options }) {
  const set = (patch: Partial<DealFilter>) => onChange({ ...value, ...patch });
  const pick = "h-8 w-auto py-0 text-sm";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm" data-deal-filters>
      <Select aria-label="Filter by owner" value={value.owner ?? ""} onChange={(e) => set({ owner: e.target.value || undefined })} className={pick}>
        <option value="">Any owner</option>
        {options.owners.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        {options.noOwner ? <option value="none">No owner</option> : null}
      </Select>
      <Select aria-label="Filter by tag" value={value.tag ?? ""} onChange={(e) => set({ tag: e.target.value || undefined })} className={pick}>
        <option value="">Any tag</option>
        {options.tags.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </Select>
      <Select aria-label="Filter by source" value={value.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })} className={pick}>
        <option value="">Any source</option>
        {options.sources.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
        {options.noSource ? <option value="none">No source</option> : null}
      </Select>
      <Select
        aria-label="Filter by date added"
        value={value.addedDays ? String(value.addedDays) : ""}
        onChange={(e) => set({ addedDays: e.target.value ? Number(e.target.value) : undefined })}
        className={pick}
      >
        <option value="">Added any time</option>
        {DEAL_ADDED_DAYS.map((d) => (
          <option key={d} value={d}>
            Added in the last {d === 365 ? "year" : `${d} days`}
          </option>
        ))}
      </Select>
      <span className="flex items-center gap-1">
        <Input
          aria-label="Minimum value"
          inputMode="decimal"
          placeholder="Min ₹"
          defaultValue={value.minValue ?? ""}
          key={`min-${value.minValue ?? ""}`}
          onBlur={(e) => set({ minValue: number(e.target.value) })}
          onKeyDown={(e) => e.key === "Enter" && set({ minValue: number(e.currentTarget.value) })}
          className="h-8 w-24 text-sm"
        />
        <span className="text-muted">to</span>
        <Input
          aria-label="Maximum value"
          inputMode="decimal"
          placeholder="Max ₹"
          defaultValue={value.maxValue ?? ""}
          key={`max-${value.maxValue ?? ""}`}
          onBlur={(e) => set({ maxValue: number(e.target.value) })}
          onKeyDown={(e) => e.key === "Enter" && set({ maxValue: number(e.currentTarget.value) })}
          className="h-8 w-24 text-sm"
        />
      </span>
      {dealFilterCount(value) > 0 ? (
        <Button variant="ghost" size="sm" onClick={() => onChange({})}>
          <X /> Clear filters
        </Button>
      ) : null}
    </div>
  );
}
