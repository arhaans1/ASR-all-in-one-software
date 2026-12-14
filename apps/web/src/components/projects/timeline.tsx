import { addBusinessDays, formatProjectDate, summarizeProject, type PhaseLike } from "@asr/core/project-progress";
import { Badge } from "@/components/ui";
import { cn } from "@/components/ui/cn";

const DAY = 86_400_000;

/** A phase's planned window from its tasks' start and length (business days after work starts), if any task has one. */
function plannedDays(tasks: PhaseLike["tasks"]): { start: number; end: number } | null {
  const timed = tasks.filter((t) => t.startDays != null || t.durationDays != null);
  if (!timed.length) return null;
  return { start: Math.min(...timed.map((t) => t.startDays ?? 0)), end: Math.max(...timed.map((t) => (t.startDays ?? 0) + (t.durationDays ?? 1))) };
}
const STATUS = { done: ["Done", "success", "bg-success"], active: ["In progress", "brand", "bg-brand"], awaiting: ["Waiting for approval", "warning", "bg-warning"], upcoming: ["Coming up", "neutral", "bg-line-strong"] } as const;

/**
 * The project's phases as bars on a calendar (docs/ONBOARDING-REVAMP.md §2). A phase starts when the one before ends;
 * it ends when it was finished, else on its due date, else an estimate (its business days, or 3), so dates the
 * project doesn't know yet are drawn dashed.
 */
export function ProjectTimeline({ phases, createdAt, now = new Date() }: { phases: PhaseLike[]; createdAt: Date | string; now?: Date }) {
  const summary = summarizeProject(phases, now);
  let cursor = new Date(createdAt);
  // Work starts when onboarding is complete (or, until then, where the onboarding phases end); tasks with a planned
  // start and length (docs/ONBOARDING-REVAMP.md "Task timing and order") place their phase from there.
  let workStart: Date | null = summary.onboardingCompletedAt ? new Date(summary.onboardingCompletedAt) : null;
  const rows = summary.phases.map((p) => {
    const plan = plannedDays(p.tasks);
    if (!p.tasks.some((t) => t.isOnboarding)) workStart ??= cursor;
    const planned = plan && workStart && !p.tasks.some((t) => t.isOnboarding) ? { start: new Date(addBusinessDays(workStart.toISOString(), plan.start)), end: new Date(addBusinessDays(workStart.toISOString(), plan.end)) } : null;
    const start = planned && p.status !== "done" ? planned.start : cursor;
    const known = p.completedAt ?? p.dueDate;
    let end = known ? new Date(known) : planned ? planned.end : new Date(addBusinessDays(start.toISOString(), p.dueDays ?? 3));
    if (end < start) end = start;
    if (!known && p.status !== "done" && end < now) end = new Date(addBusinessDays(now.toISOString(), p.dueDays ?? 3));
    cursor = planned ? (end > cursor ? end : cursor) : end;
    return { ...p, start, end, estimated: !known };
  });
  if (!rows.length) return <p className="text-sm text-muted">No phases yet.</p>;
  const min = Math.min(new Date(createdAt).getTime(), ...rows.map((r) => r.start.getTime()));
  const max = Math.max(now.getTime() + DAY, ...rows.map((r) => r.end.getTime() + DAY));
  const pct = (t: number) => ((t - min) / (max - min)) * 100;
  const today = pct(now.getTime());
  return (
    <div className="overflow-x-auto" data-testid="project-timeline">
      <div className="min-w-[640px]">
        <div className="relative mb-2 ml-[34%] h-5 text-xs text-muted">
          <span className="absolute left-0">{formatProjectDate(new Date(min).toISOString())}</span>
          <span className="absolute right-0">{formatProjectDate(new Date(max).toISOString())}</span>
        </div>
        <ul className="space-y-2">
          {rows.map((r) => {
            const [label, tone, bar] = STATUS[r.status];
            const left = pct(r.start.getTime());
            const width = Math.max(pct(r.end.getTime() + DAY) - left, 1.5);
            return (
              <li key={r.id} className="grid grid-cols-[34%_1fr] items-center gap-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{r.name}</p>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <Badge tone={tone}>{label}</Badge>
                    {r.done}/{r.total}
                    <span>
                      {r.status === "done" && r.completedAt ? `Finished ${formatProjectDate(r.completedAt)}` : r.dueDate ? `Due ${formatProjectDate(r.dueDate)}` : r.dueHint ?? ""}
                    </span>
                  </p>
                </div>
                <div className="relative h-7 rounded-md bg-surface-muted">
                  <div className="absolute inset-y-0 w-px bg-danger/60" style={{ left: `${today}%` }} aria-hidden />
                  <div
                    className={cn("absolute inset-y-1 rounded", bar, r.estimated && r.status !== "done" && "opacity-50 [background-image:repeating-linear-gradient(45deg,transparent,transparent_4px,rgb(255_255_255/0.4)_4px,rgb(255_255_255/0.4)_8px)]")}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${r.name}: ${formatProjectDate(r.start.toISOString())} – ${formatProjectDate(r.end.toISOString())}${r.estimated ? " (estimate)" : ""}`}
                  />
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 ml-[34%] flex items-center gap-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1"><span className="h-3 w-px bg-danger/60" /> Today</span>
          <span>Striped bars are estimates until the phase before them is finished.</span>
        </p>
      </div>
    </div>
  );
}
