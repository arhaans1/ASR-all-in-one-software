"use client";

import { summarizeProject } from "@asr/core/project-progress";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { BoardPhase } from "./board";
import type { TickAction } from "./step-tick";

type Column = "todo" | "doing" | "client" | "done";
const COLUMNS: { key: Column; label: string; hint: string }[] = [
  { key: "todo", label: "To do", hint: "Later phases" },
  { key: "doing", label: "In progress", hint: "Our team, now" },
  { key: "client", label: "Waiting on client", hint: "The client's part, now" },
  { key: "done", label: "Done", hint: "Finished" },
];

/**
 * The project as a board (docs/ONBOARDING-REVAMP.md §2): every task in one of four columns, worked out from the phases
 * (the phase in hand is "now"). The team ticks tasks off here; the client ticks their own (`onOwnTick`).
 */
export function ProjectKanban({ phases, canEdit, onOp, onOwnTick }: { phases: BoardPhase[]; canEdit: boolean; onOp?: (op: { op: "setDone"; id: string; done: boolean }) => Promise<{ ok: true; data: string } | { ok?: false; error: string }>; onOwnTick?: TickAction }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [shown, setDone] = useOptimistic(phases, (state, { id, done }: { id: string; done: boolean }) => state.map((p) => ({ ...p, tasks: p.tasks.map((t) => (t.id === id ? { ...t, done } : t)) })));
  const summary = summarizeProject(shown);
  const now = new Set(summary.phases.filter((p) => p.status === "active" || p.status === "awaiting").map((p) => p.id));
  const cards = summary.phases.flatMap((p) =>
    p.tasks.map((t) => ({ ...t, phase: p.name, column: (t.done ? "done" : !now.has(p.id) ? "todo" : t.owner === "client" ? "client" : "doing") as Column })),
  );
  const canTick = (owner: string) => canEdit || (!!onOwnTick && owner === "client");
  const toggle = (id: string, done: boolean) =>
    start(async () => {
      setDone({ id, done });
      const res = canEdit ? await onOp?.({ op: "setDone", id, done }) : await onOwnTick?.(id, done);
      if (res && !res.ok) toast.error(res.error);
      router.refresh();
    });
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" data-testid="project-kanban">
      {COLUMNS.map((col) => {
        const list = cards.filter((c) => c.column === col.key);
        return (
          <section key={col.key} className="flex min-h-40 flex-col rounded-xl border border-line bg-surface-muted/60" aria-label={col.label} data-column={col.key}>
            <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
              <span>
                <span className="block text-sm font-semibold text-ink">{col.label}</span>
                <span className="block text-xs text-muted">{col.hint}</span>
              </span>
              <Badge tone={col.key === "done" ? "success" : col.key === "client" ? "warning" : "neutral"}>{list.length}</Badge>
            </header>
            <ul className="max-h-[560px] flex-1 space-y-2 overflow-y-auto p-2">
              {list.map((c) => (
                <li key={c.id} className={cn("rounded-lg border border-line bg-surface p-2.5 text-sm shadow-xs", c.done && "opacity-70")}>
                  <label className={cn("flex items-start gap-2", canTick(c.owner) ? "cursor-pointer" : "cursor-default")}>
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 rounded border-line-strong accent-[var(--brand)]"
                      checked={c.done}
                      disabled={!canTick(c.owner) || pending}
                      onChange={(e) => toggle(c.id, e.target.checked)}
                      aria-label={`Done: ${c.name}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-ink", c.done && "line-through")}>{c.name}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted">
                        {c.phase}
                        {c.owner === "client" ? <Badge tone="warning">Client</Badge> : null}
                        {c.isApproval ? <Badge tone="brand">Approval</Badge> : null}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
              {list.length === 0 ? <li className="px-1 py-4 text-center text-xs text-subtle">Nothing here</li> : null}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
