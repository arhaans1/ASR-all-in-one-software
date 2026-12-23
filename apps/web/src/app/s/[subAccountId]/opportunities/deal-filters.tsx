"use client";

import { FILTER_DATE_OPTIONS, type DateRangeValue } from "@asr/core/date-range";
import { dealFilterCount, type DealFilter } from "@asr/core/deal-filter";
import { X } from "lucide-react";
import { DateRangePicker } from "@/components/date-range-picker";
import { Button, Input, Select } from "@/components/ui";

type Options = { owners: string[]; noOwner: boolean; tags: string[]; sources: string[]; noSource: boolean };

const number = (v: string) => {
  const n = Number(v.replace(/,/g, ""));
  return v.trim() === "" || !Number.isFinite(n) ? undefined : n;
};

/**
 * The filter row above the board and the list (docs/CONTACTS.md "Deal filters"): owner, contact tag, source, value
 * range and when the deal was added. The first ones narrow the deals on screen, the date is in the address (the page
 * loads those deals); the stage totals and the count follow both.
 */
export function DealFilters({ value, onChange, options, added, onClear }: { value: DealFilter; onChange: (f: DealFilter) => void; options: Options; added: DateRangeValue; onClear: () => void }) {
  const set = (patch: Partial<DealFilter>) => onChange({ ...value, ...patch });
  // The choice stays in its list when no deal in the dates picked has it.
  const kept = (list: string[], v?: string) => (v && v !== "none" && !list.includes(v) ? [v, ...list] : list);
  const pick = "h-8 w-auto py-0 text-sm";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm" data-deal-filters>
      <Select aria-label="Filter by owner" value={value.owner ?? ""} onChange={(e) => set({ owner: e.target.value || undefined })} className={pick}>
        <option value="">Any owner</option>
        {kept(options.owners, value.owner).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        {options.noOwner || value.owner === "none" ? <option value="none">No owner</option> : null}
      </Select>
      <Select aria-label="Filter by tag" value={value.tag ?? ""} onChange={(e) => set({ tag: e.target.value || undefined })} className={pick}>
        <option value="">Any tag</option>
        {kept(options.tags, value.tag).map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </Select>
      <Select aria-label="Filter by source" value={value.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })} className={pick}>
        <option value="">Any source</option>
        {kept(options.sources, value.source).map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
        {options.noSource || value.source === "none" ? <option value="none">No source</option> : null}
      </Select>
      <DateRangePicker options={FILTER_DATE_OPTIONS} value={added} prefix="Added" label="Filter by date added" size="sm" align="start" />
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
      {dealFilterCount(value) > 0 || added.range ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X /> Clear filters
        </Button>
      ) : null}
    </div>
  );
}
