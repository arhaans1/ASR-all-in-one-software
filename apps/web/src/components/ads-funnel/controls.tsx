"use client";

import type { DateOption } from "@asr/core/date-range";
import { PRESETS } from "@asr/core/meta-ads-metrics";
import { usePathname, useSearchParams } from "next/navigation";
import { DateRangePicker } from "@/components/date-range-picker";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui";

/** The page's address with some query values set (null removes one); every other value is kept. */
export function useHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (set: Record<string, string | null>) => {
    const q = new URLSearchParams(params?.toString() ?? "");
    for (const [k, v] of Object.entries(set)) {
      if (v == null) q.delete(k);
      else q.set(k, v);
    }
    const s = q.toString();
    return s ? `${pathname}?${s}` : pathname;
  };
}

/** First touch / Last touch: which ad click a lead or sale is counted for (`?touch=`). */
export function AdsTouchToggle({ touch }: { touch: "first" | "last" }) {
  const href = useHref();
  return (
    <div role="group" aria-label="Attribution" className="inline-flex rounded-lg border border-line bg-surface-muted p-0.5 text-xs font-medium print:hidden" data-attribution-toggle="">
      {(
        [
          ["first", "First touch"],
          ["last", "Last touch"],
        ] as const
      ).map(([key, label]) => (
        <Link key={key} href={href({ touch: key === "first" ? null : key })} aria-current={touch === key ? "true" : undefined} className={cn("rounded-md px-2.5 py-1", touch === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
          {label}
        </Link>
      ))}
    </div>
  );
}

/**
 * The date picker of the ads and Google Analytics screens: their own presets and `since` / `until` in the address.
 * "Last N days" ends yesterday there, as in Ads Manager and Google Analytics. `range`: the preset's name in the address.
 */
export function AdsDatePicker({ options = PRESETS, selection, range = "range", label, prefix }: { options?: DateOption[]; selection: { preset: string; since: string; until: string }; range?: string; label?: string; prefix?: string }) {
  return (
    <span className="inline-flex max-w-full" data-ads-dates="">
      <DateRangePicker
        options={options}
        value={{ range: selection.preset, from: selection.since || undefined, to: selection.until || undefined }}
        names={{ range, from: "since", to: "until" }}
        // The report's own dates stay when the ads have theirs.
        drop={range === "range" ? ["page", "from", "to"] : ["page"]}
        keepDays={range !== "range"}
        label={label}
        prefix={prefix}
        note="“Last … days” ends yesterday."
        align="start"
      />
    </span>
  );
}
