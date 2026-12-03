"use client";

import { Tag } from "lucide-react";
import { useRouter } from "next/navigation";
import { cn } from "@/components/ui";
import { inputClass } from "@/components/ui/form";

/** Dropdown to filter contacts by tag (keeps the current list, search and filters: `href` is the address without a tag). */
export function TagFilter({ tags, current, href }: { tags: { tag: string; count: number }[]; current: string; href: string }) {
  const router = useRouter();
  if (tags.length === 0) return null;
  return (
    <label className="relative">
      <span className="sr-only">Filter by tag</span>
      <Tag className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
      <select
        value={current}
        onChange={(e) => {
          const tag = e.target.value;
          router.push(tag ? `${href}${href.includes("?") ? "&" : "?"}tag=${encodeURIComponent(tag)}` : href);
        }}
        className={cn(inputClass, "h-9 w-48 pl-9", current && "border-brand text-brand")}
      >
        <option value="">All tags</option>
        {tags.map((t) => (
          <option key={t.tag} value={t.tag}>
            {t.tag} ({t.count})
          </option>
        ))}
      </select>
    </label>
  );
}
