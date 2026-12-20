"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { useHref } from "@/components/ads-funnel/controls";
import { cn, Input, Select } from "@/components/ui";

const pill = (on: boolean) => cn("rounded-md px-2.5 py-1", on ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink");

/** Search, Active / All, and the sort for the Meta Ads drill-down (`?q=`, `?status=`, `?sort=`); other values are kept. */
export function BreakdownFilters({ q, status, sort, sorts }: { q: string; status: "active" | "all"; sort: string; sorts: { key: string; label: string }[] }) {
  const href = useHref();
  const router = useRouter();
  const [text, setText] = useState(q);
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden" data-breakdown-filters="">
      <form
        role="search"
        className="relative min-w-0 flex-1 sm:max-w-xs"
        onSubmit={(e) => {
          e.preventDefault();
          router.push(href({ q: text.trim() ? text.trim().slice(0, 100) : null }));
        }}
      >
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name or id" aria-label="Search campaigns, ad sets and ads" className="pl-8" maxLength={100} />
      </form>
      <div role="group" aria-label="Status" className="inline-flex rounded-lg border border-line bg-surface-muted p-0.5 text-xs font-medium">
        <Link href={href({ status: "active" })} aria-current={status === "active" ? "true" : undefined} className={pill(status === "active")}>
          Active
        </Link>
        <Link href={href({ status: null })} aria-current={status === "all" ? "true" : undefined} className={pill(status === "all")}>
          All
        </Link>
      </div>
      <label className="flex items-center gap-1.5 text-xs font-medium text-muted">
        Sort by
        <Select value={sort} onChange={(e) => router.push(href({ sort: e.target.value === "spend" ? null : e.target.value }))} aria-label="Sort by" className="h-8 w-auto py-0 text-xs">
          {sorts.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </Select>
      </label>
    </div>
  );
}
