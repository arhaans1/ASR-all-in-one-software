"use client";

import { ArrowUpDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

const OPTIONS = [
  ["recent", "Recently active"],
  ["newest", "Newest"],
  ["name", "A–Z"],
] as const;

/** The Members tab's sort (docs/COMMUNITY.md "Members tab"): recently active by default, newest, or A–Z; back to page 1. */
export function MemberSort({ value }: { value: string }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  return (
    // On phones it's a 44px icon button (the native picker opens on tap), so the search box keeps the room.
    <label className="relative flex h-11 shrink-0 items-center rounded-xl bg-white ring-1 ring-black/10 focus-within:ring-black/30">
      <ArrowUpDown className="pointer-events-none absolute left-3.5 size-4 text-[var(--muted)] sm:left-3 sm:text-[var(--muted)]" aria-hidden="true" />
      <span className="sr-only">Sort</span>
      <select
        data-testid="member-sort"
        value={value}
        onChange={(e) => {
          const next = new URLSearchParams(params.toString());
          if (e.target.value === "recent") next.delete("sort");
          else next.set("sort", e.target.value);
          next.delete("page");
          const qs = next.toString();
          router.push(qs ? `${path}?${qs}` : path, { scroll: false });
        }}
        className="h-full w-11 appearance-none rounded-xl bg-transparent text-base text-transparent outline-none sm:w-auto sm:pr-8 sm:pl-9 sm:text-sm sm:font-medium sm:text-[var(--text-soft)]"
      >
        {OPTIONS.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      <svg className="pointer-events-none absolute right-3 hidden size-3.5 sm:block text-[var(--muted)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
      </svg>
    </label>
  );
}
