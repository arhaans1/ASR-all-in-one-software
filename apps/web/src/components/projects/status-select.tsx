"use client";

import { Check, ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import { cn } from "@/components/ui/cn";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { PROJECT_STATUSES, projectStatusLabel, type ProjectStatus } from "@asr/core/project-templates";

const LOOK: Record<ProjectStatus, { pill: string; dot: string }> = {
  onboarding: { pill: "bg-brand-soft text-brand", dot: "bg-brand" },
  in_progress: { pill: "bg-brand-soft text-brand", dot: "bg-brand" },
  pending_approval: { pill: "bg-warning/10 text-warning-strong", dot: "bg-warning" },
  ready_to_launch: { pill: "bg-success/10 text-success-strong", dot: "bg-success" },
  launched: { pill: "bg-success/10 text-success-strong", dot: "bg-success" },
  on_hold: { pill: "bg-warning/10 text-warning-strong", dot: "bg-warning" },
  closed: { pill: "bg-surface-muted text-muted", dot: "bg-muted" },
  archived: { pill: "bg-surface-muted text-muted", dot: "bg-muted" },
};
/** The menu's groups, the same as the Client Hub's Active, Launched, Paused and Closed chips. */
const GROUPS: { label: string; statuses: ProjectStatus[] }[] = [
  { label: "Active", statuses: ["onboarding", "in_progress", "pending_approval", "ready_to_launch"] },
  { label: "Launched", statuses: ["launched"] },
  { label: "Paused or finished", statuses: ["on_hold", "closed", "archived"] },
];
const HINT: Partial<Record<ProjectStatus, string>> = { on_hold: "Paused for now", closed: "Completed", archived: "Off the lists" };
const look = (status: string) => LOOK[status as ProjectStatus] ?? LOOK.closed;
const PILL = "inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap";

/** The project's status, to read (the client's side). */
export function StatusPill({ value }: { value: string }) {
  return <span data-project-status={value} className={cn(PILL, look(value).pill)}>{projectStatusLabel(value)}</span>;
}

/**
 * The project's status next to its name (docs/PROJECTS.md "Dashboard tabs"): the pill opens the list, and a pick is saved at
 * once. It shows straight away; if saving fails it goes back, with the reason.
 */
export function StatusSelect({ value, onChange }: { value: string; onChange: (status: string) => Promise<{ ok: true; data: unknown } | { ok?: false; error: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [shown, setShown] = useOptimistic(value);
  const pick = (next: string) => {
    if (next === shown) return;
    start(async () => {
      setShown(next);
      const res = await onChange(next).catch(() => ({ ok: false as const, error: "That didn't save. Check your connection and try again." }));
      if (!res.ok) toast.error(res.error);
      else toast.success(`Status: ${projectStatusLabel(next)}`);
      router.refresh();
    });
  };
  return (
    <DropdownMenu
      align="start"
      className="min-w-56"
      trigger={
        <button type="button" disabled={pending} aria-label={`Project status: ${projectStatusLabel(shown)}`} data-project-status={shown} className={cn(PILL, "pr-1.5 hover:ring-1 hover:ring-current/30 hover:ring-inset", look(shown).pill)}>
          {projectStatusLabel(shown)}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      }
    >
      {GROUPS.map((g, i) => (
        <div key={g.label} role="group" aria-label={g.label}>
          {i ? <DropdownSeparator /> : null}
          <DropdownLabel>{g.label}</DropdownLabel>
          {g.statuses.map((s) => (
            <DropdownItem key={s} onSelect={() => pick(s)}>
              <span className={cn("size-2 shrink-0 rounded-full", look(s).dot)} aria-hidden />
              {PROJECT_STATUSES.find((x) => x.value === s)!.label}
              {HINT[s] ? <span className="text-xs text-muted">{HINT[s]}</span> : null}
              {s === shown ? <Check className="ml-auto text-brand!" aria-label="Now" /> : null}
            </DropdownItem>
          ))}
        </div>
      ))}
    </DropdownMenu>
  );
}
