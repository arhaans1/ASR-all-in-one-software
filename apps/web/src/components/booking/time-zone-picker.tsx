"use client";

import { Check, ChevronDown, Globe, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "../ui/cn";

/** "GMT+5:30" for a time zone right now ("" when the browser can't say). */
function offsetOf(tz: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value === "GMT" ? "GMT+0" : (part?.value ?? "");
  } catch {
    return "";
  }
}

/** "Asia/Kolkata" → "Kolkata (Asia)": the city first, as people search for it. */
export function zoneLabel(tz: string): string {
  const parts = tz.split("/");
  const city = (parts.at(-1) ?? tz).replace(/_/g, " ");
  return parts.length > 1 ? `${city} (${parts.slice(0, -1).join(" / ").replace(/_/g, " ")})` : city;
}

function allZones(extra: string[]): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  return Array.from(new Set([...extra, ...zones])).filter(Boolean);
}

/**
 * The visitor's time zone on the booking page, searchable (docs/CALENDARS.md "Booking page"): a button with the zone and
 * its offset, opening a list filtered as they type (city, region or "GMT+5:30"). Enter picks the first match, Escape
 * closes.
 */
export function TimeZonePicker({ value, onChange, className }: { value: string; onChange: (tz: string) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const zones = useMemo(() => (open ? allZones([value]).map((tz) => ({ tz, label: zoneLabel(tz), offset: offsetOf(tz) })) : []), [open, value]);
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  const shown = useMemo(() => {
    if (!q) return zones;
    return zones.filter((z) => `${z.tz} ${z.label} ${z.offset}`.toLowerCase().replace(/_/g, " ").includes(q));
  }, [zones, q]);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const pick = (tz: string) => {
    onChange(tz);
    setOpen(false);
    setQuery("");
  };
  return (
    <div ref={box} className={cn("relative", className)} data-bk="tz">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`Time zone: ${zoneLabel(value)}. Change`}
        className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg text-left hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Globe className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{zoneLabel(value)}</span>
        <span className="shrink-0 text-xs opacity-70">{offsetOf(value)}</span>
        <ChevronDown className={cn("size-3.5 shrink-0 transition", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="absolute left-0 z-30 mt-1 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-black/10 bg-white text-[#0b0b10] shadow-xl">
          <label className="flex items-center gap-2 border-b border-black/10 px-3">
            <Search className="size-4 shrink-0 opacity-50" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setOpen(false);
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (shown[0]) pick(shown[0].tz);
                }
              }}
              placeholder="Search city or GMT offset"
              aria-label="Search time zones"
              aria-controls={listId}
              className="h-10 w-full bg-transparent text-[16px] outline-none sm:text-sm"
            />
          </label>
          <ul id={listId} role="listbox" aria-label="Time zones" className="asr-bk-tz asr-bk-scroll max-h-64 overflow-y-auto overscroll-contain py-1">
            {shown.slice(0, 200).map((z) => (
              <li key={z.tz} role="option" aria-selected={z.tz === value}>
                <button type="button" onClick={() => pick(z.tz)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-black/5">
                  <Check className={cn("size-3.5 shrink-0", z.tz === value ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 flex-1 truncate">{z.label}</span>
                  <span className="shrink-0 text-xs opacity-60">{z.offset}</span>
                </button>
              </li>
            ))}
            {!shown.length ? <li className="px-3 py-3 text-sm opacity-60">No time zone matches “{query.trim()}”.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
