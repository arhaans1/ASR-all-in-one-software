"use client";

import type { ContactFilter } from "@asr/core/contact-filter";
import { Filter } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Button, cn } from "@/components/ui";
import type { FilterBuilderProps } from "./filter-builder";

// The dialog and the filter rules it checks with (zod, about 30 KB compressed) load once the page is idle, or on hover
// or focus if that comes first, so they're out of the contacts list's first load but ready when "Filters" is clicked.
const loadDialog = () => import("./filter-builder");
const FilterDialog = dynamic(() => loadDialog().then((m) => m.FilterDialog), { ssr: false });

/** How many filter parts are set (the list's filter is already cleaned on the server), plus the tag picked on the side. */
export function activeFilterCount(filter: ContactFilter, tag: string): number {
  return Object.entries(filter).filter(([k, v]) => k !== "q" && v !== undefined).length + (tag ? 1 : 0);
}

/** "Filters" button; the dialog (filter-builder.tsx) builds a contact filter and opens the list with it. */
export function FilterBuilder(props: FilterBuilderProps) {
  const [open, setOpen] = useState(false);
  // Each opening mounts the dialog afresh, so it starts from the list's current filter.
  const [session, setSession] = useState(0);
  const active = activeFilterCount(props.filter, props.tag);
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500));
    const handle = idle(() => void loadDialog());
    return () => (window.cancelIdleCallback ?? window.clearTimeout)(handle);
  }, []);
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onPointerEnter={() => void loadDialog()}
        onFocus={() => void loadDialog()}
        onClick={() => {
          setSession((n) => n + 1);
          setOpen(true);
        }}
        className={cn("h-9", active > 0 && "border-brand text-brand")}
      >
        <Filter /> Filters{active > 0 ? ` (${active})` : ""}
      </Button>
      {session > 0 ? <FilterDialog key={session} {...props} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}
