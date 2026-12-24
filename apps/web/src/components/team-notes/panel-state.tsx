"use client";

import { ListChecks, NotebookPen } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/components/ui/cn";

/**
 * On a phone the notes are a screen of their own (`?panel=notes`), so the phone's Back button closes them; on a computer
 * they're always beside the tasks and this changes nothing.
 */
let opened = false;
const setParam = (open: boolean, replace: boolean) => {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("panel", "notes");
  else url.searchParams.delete("panel");
  window.history[replace ? "replaceState" : "pushState"](null, "", url);
};

export const openNotesPanel = () => {
  opened = true;
  setParam(true, false);
};
export const closeNotesPanel = () => {
  if (opened) window.history.back();
  else setParam(false, true); // opened by a link: there's nothing of ours to go back to
};
export function useNotesPanel(): boolean {
  const open = useSearchParams().get("panel") === "notes";
  useEffect(() => {
    if (!open) opened = false;
  }, [open]);
  return open;
}

/** The header's amber "Team notes (3)" on a phone. */
export function NotesButton({ count, label = "Team notes" }: { count: number; label?: string }) {
  return (
    <button type="button" onClick={openNotesPanel} data-notes-open className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 text-xs font-semibold whitespace-nowrap text-warning-strong hover:bg-warning/15 lg:hidden">
      <NotebookPen className="size-3.5" aria-hidden /> {label} <span className="tabular-nums">({count})</span>
    </button>
  );
}

/** Tasks | Team notes, above the tasks on a phone. */
export function NotesSwitch({ count, label = "Team notes" }: { count: number; label?: string }) {
  const open = useNotesPanel();
  const item = "flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5";
  return (
    <div className="grid grid-cols-2 rounded-xl bg-surface-muted p-1 text-sm font-medium lg:hidden" role="group" aria-label="Show">
      <button type="button" aria-pressed={!open} className={cn(item, "bg-surface text-ink shadow-xs")}>
        <ListChecks className="size-4" aria-hidden /> Tasks
      </button>
      <button type="button" aria-pressed={open} onClick={openNotesPanel} className={cn(item, "text-muted hover:text-ink")}>
        <NotebookPen className="size-4" aria-hidden /> {label} <span className="text-xs tabular-nums">{count}</span>
      </button>
    </div>
  );
}
