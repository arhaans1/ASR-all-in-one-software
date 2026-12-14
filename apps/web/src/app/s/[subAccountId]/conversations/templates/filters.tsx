"use client";

import { TEMPLATE_STATUS_LABEL } from "@asr/core/whatsapp-template-text";
import { Search } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Input, Select } from "@/components/ui";

const CATEGORY_LABEL = { MARKETING: "Marketing", UTILITY: "Utility", AUTHENTICATION: "Authentication" } as const;

/**
 * Search and filters on the templates page. A search or a filter looks through every folder (each match shows its
 * folder); the selects apply as soon as they change, the search on Enter.
 */
export function TemplateFilters({ base, q, status, category }: { base: string; q: string; status: string; category: string }) {
  const submit = (e: { currentTarget: HTMLSelectElement }) => e.currentTarget.form?.requestSubmit();
  return (
    <form role="search" action={base} className="mb-3 flex flex-wrap items-center gap-2" data-template-filters>
      <div className="relative w-full max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <Input type="search" name="q" defaultValue={q} maxLength={100} placeholder="Search templates" aria-label="Search templates by name or message" className="pl-8" />
      </div>
      <Select name="status" defaultValue={status} onChange={submit} aria-label="Filter by status" className="w-auto">
        <option value="">Any status</option>
        {Object.entries(TEMPLATE_STATUS_LABEL).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
      <Select name="category" defaultValue={category} onChange={submit} aria-label="Filter by category" className="w-auto">
        <option value="">Any category</option>
        {Object.entries(CATEGORY_LABEL).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
      <noscript>
        <button type="submit" className="text-sm text-muted underline">
          Apply
        </button>
      </noscript>
      {q || status || category ? (
        <Link href={base} className="text-sm text-muted hover:text-ink hover:underline">
          Clear
        </Link>
      ) : null}
    </form>
  );
}
