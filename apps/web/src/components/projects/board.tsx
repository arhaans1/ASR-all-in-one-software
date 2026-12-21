"use client";

import { formatProjectDate, summarizeProject, waitingFor, type PhaseSummary } from "@asr/core/project-progress";
import { ArrowDown, ArrowUp, CalendarClock, Check, ChevronDown, Loader2, Lock, Pencil, Plus, Trash2, UserRound, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/ui/overlay";

export type BoardTask = {
  id: string;
  name: string;
  position: number;
  owner: string;
  isOnboarding: boolean;
  isApproval: boolean;
  taskKey: string | null;
  done: boolean;
  completedAt: Date | string | null;
  assigneeId?: string | null;
  /** Timing and order (docs/ONBOARDING-REVAMP.md "Task timing and order"). */
  startDays?: number | null;
  durationDays?: number | null;
  dependsOn?: string | null;
};
export type BoardPhase = { id: string; name: string; position: number; dueAfter: string | null; dueDays: number | null; tasks: BoardTask[] };

type Op =
  | { op: "addPhase"; name: string }
  | { op: "updatePhase"; id: string; name: string; dueAfter: "onboarding" | "approval" | null; dueDays: number | null }
  | { op: "deletePhase"; id: string }
  | { op: "movePhase"; id: string; direction: -1 | 1 }
  | { op: "addTask"; phaseId: string; name: string; owner: "team" | "client" }
  | { op: "updateTask"; id: string; name: string; owner: "team" | "client"; isOnboarding: boolean; isApproval: boolean }
  | { op: "setDone"; id: string; done: boolean }
  | { op: "deleteTask"; id: string }
  | { op: "moveTask"; id: string; direction: -1 | 1 }
  | { op: "assignTask"; id: string; assigneeId: string | null };

type Filter = "all" | "team" | "client";

/** "Day 3 · 2 days": when the template planned it, in business days after work starts. */
const taskTiming = (t: BoardTask) =>
  [t.startDays != null ? `Day ${t.startDays + 1}` : null, t.durationDays != null ? `${t.durationDays} day${t.durationDays === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ");

/**
 * The project board: one column in project order. The phase in hand is open at the top, later
 * phases wait (locked on template projects) below it, finished phases move to "Completed".
 */
export function ProjectBoard({
  phases: serverPhases,
  canEdit,
  sequential,
  onOp,
  teamLabel = "Team",
  team,
}: {
  phases: BoardPhase[];
  canEdit: boolean;
  sequential: boolean;
  onOp: (op: Op) => Promise<{ ok: true; data: string } | { ok?: false; error: string }>;
  teamLabel?: string;
  /** The agency team: team tasks get an "Assign to" menu (the task then shows on that person's board). */
  team?: { userId: string; name: string | null; email: string | null }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [showDone, setShowDone] = useState(false);
  const [editTask, setEditTask] = useState<BoardTask | null>(null);
  const [editPhase, setEditPhase] = useState<BoardPhase | null>(null);

  // Ticks show at once; the server's answer replaces them (or rolls them back on error).
  const [ticks, setTick] = useOptimistic<Record<string, boolean>, { id: string; done: boolean }>({}, (s, a) => ({ ...s, [a.id]: a.done }));
  const [assigned, setAssigned] = useOptimistic<Record<string, string | null>, { id: string; assigneeId: string | null }>({}, (s, a) => ({ ...s, [a.id]: a.assigneeId }));
  const phases = serverPhases.map((p) => ({
    ...p,
    tasks: p.tasks.map((t) => ({ ...t, ...(t.id in ticks ? { done: ticks[t.id]! } : {}), ...(t.id in assigned ? { assigneeId: assigned[t.id]! } : {}) })),
  }));

  const run = (op: Op, after?: () => void) =>
    start(async () => {
      if (op.op === "setDone") setTick({ id: op.id, done: op.done });
      if (op.op === "assignTask") setAssigned({ id: op.id, assigneeId: op.assigneeId });
      const res = await onOp(op);
      if (!res.ok) return void toast.error(res.error);
      after?.();
      router.refresh();
    });

  const summary = summarizeProject(phases);
  const allTasks = phases.flatMap((p) => p.tasks);
  const byId = new Map(summary.phases.map((p) => [p.id, p]));
  const matches = (t: BoardTask) => filter === "all" || (filter === "client" ? t.owner === "client" : t.owner !== "client");
  const isDone = (p: BoardPhase) => {
    const shown = p.tasks.filter(matches);
    return shown.length > 0 && shown.every((t) => t.done);
  };
  const ordered = [...phases].sort((a, b) => a.position - b.position);
  const numbered = ordered.map((p, i) => ({ phase: p, number: i + 1 }));
  const shown = numbered.filter(({ phase }) => filter === "all" || phase.tasks.some(matches) || (canEdit && phase.tasks.length === 0));
  const openRows = shown.filter(({ phase }) => !isDone(phase));
  const doneRows = shown.filter(({ phase }) => isDone(phase));
  const focusId = openRows[0]?.phase.id ?? null;
  const locked = (p: BoardPhase) => sequential && p.id !== focusId && !isDone(p);
  const isOpen = (p: BoardPhase) => !locked(p) && (open[p.id] ?? p.id === focusId);
  const clientOpen = phases.flatMap((p) => p.tasks).filter((t) => t.owner === "client" && !t.done).length;

  const row = ({ phase, number }: { phase: BoardPhase; number: number }) => {
    const s = byId.get(phase.id);
    const isLocked = locked(phase);
    const expanded = isOpen(phase);
    const done = isDone(phase);
    const tasks = [...phase.tasks].sort((a, b) => a.position - b.position);
    const idx = ordered.findIndex((p) => p.id === phase.id);
    return (
      <Card key={phase.id} className={cn(done && "border-success/30 bg-success/5", isLocked && "opacity-75")}>
        <div className="flex items-center gap-2 px-4 py-3">
          <button
            type="button"
            aria-expanded={expanded}
            aria-disabled={isLocked}
            title={isLocked ? "Locked until the phase above is complete" : undefined}
            onClick={() => !isLocked && setOpen({ ...open, [phase.id]: !expanded })}
            className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left", isLocked && "cursor-not-allowed")}
          >
            <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold", done ? "bg-success text-white" : "bg-brand/10 text-brand")}>{done ? <Check className="size-3.5" /> : number}</span>
            <span className="font-semibold text-ink">{phase.name}</span>
            <span className="text-xs text-muted">
              {phase.tasks.filter((t) => t.done).length}/{phase.tasks.length} done
            </span>
            {s ? <DueLine s={s} /> : null}
            {s?.status === "awaiting" ? <Badge tone="warning">Waiting for client approval</Badge> : null}
          </button>
          {isLocked ? <Lock className="size-4 text-muted" aria-label="Locked" /> : <ChevronDown className={cn("size-4 text-muted transition-transform", expanded && "rotate-180")} />}
          {canEdit && filter === "all" ? (
            <div className="flex">
              <Icon label="Edit phase" onClick={() => setEditPhase(phase)}><Pencil /></Icon>
              <Icon label="Move phase up" disabled={idx === 0 || pending} onClick={() => run({ op: "movePhase", id: phase.id, direction: -1 })}><ArrowUp /></Icon>
              <Icon label="Move phase down" disabled={idx === ordered.length - 1 || pending} onClick={() => run({ op: "movePhase", id: phase.id, direction: 1 })}><ArrowDown /></Icon>
            </div>
          ) : null}
        </div>
        {expanded ? (
          <ul className="divide-y divide-line border-t border-line">
            {tasks.filter(matches).map((t, ti, list) => (
              // Narrow lists (a phone, or beside the side column) put the task on its own line and its controls on a second
              // one; from @xl (576 px of list) it's one row. The list's own width decides, not the screen's.
              <li key={t.id} data-task-row className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-2.5 @xl:flex-nowrap @xl:items-center">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-[var(--brand)] @xl:mt-0"
                  checked={t.done}
                  disabled={!canEdit || pending || (!t.done && !!waitingFor(t, allTasks))}
                  aria-label={`Done: ${t.name}`}
                  onChange={(e) => run({ op: "setDone", id: t.id, done: e.target.checked })}
                />
                <div className="min-w-0 flex-1">
                  <p className={cn("text-sm break-words", t.done ? "text-muted line-through" : "text-ink")}>{t.name}</p>
                  <div className="mt-0.5 flex flex-wrap gap-1.5">
                    {t.isOnboarding ? <Badge>Onboarding</Badge> : null}
                    {t.isApproval ? <Badge tone="warning">Client approval</Badge> : null}
                    {waitingFor(t, allTasks) ? (
                      <Badge>
                        <Lock className="size-3" /> After “{waitingFor(t, allTasks)!.name}”
                      </Badge>
                    ) : null}
                    {t.startDays != null || t.durationDays != null ? <span className="text-xs text-muted">{taskTiming(t)}</span> : null}
                    {t.done && t.completedAt ? <span className="text-xs text-muted">{formatProjectDate(t.completedAt)}</span> : null}
                  </div>
                </div>
                <div data-task-controls className="flex w-full min-w-0 flex-wrap items-center gap-2 pl-7 @max-[22rem]:pl-0 @xl:w-auto @xl:shrink-0 @xl:flex-nowrap @xl:pl-0">
                  {team && t.owner !== "client" ? (
                    canEdit ? (
                      <Select
                        aria-label={`Assign: ${t.name}`}
                        value={t.assigneeId ?? ""}
                        disabled={pending}
                        onChange={(e) => run({ op: "assignTask", id: t.id, assigneeId: e.target.value || null })}
                        className={cn("h-8 min-w-[7.5rem] max-w-56 flex-1 py-1 text-xs @xl:w-36 @xl:flex-none", !t.assigneeId && "text-muted")}
                      >
                        <option value="">Unassigned</option>
                        {team.map((m) => <option key={m.userId} value={m.userId}>{m.name || m.email || "Team member"}</option>)}
                      </Select>
                    ) : t.assigneeId ? (
                      <span className="shrink-0 text-xs text-muted">{memberName(team, t.assigneeId)}</span>
                    ) : null
                  ) : null}
                  <button
                    type="button"
                    disabled={!canEdit || pending}
                    title={canEdit ? "Switch who does this" : undefined}
                    onClick={() => run({ op: "updateTask", id: t.id, name: t.name, owner: t.owner === "client" ? "team" : "client", isOnboarding: t.isOnboarding, isApproval: t.isApproval })}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset [&_svg]:size-3",
                      t.owner === "client" ? "bg-warning/10 text-warning ring-warning/25" : "bg-brand-soft text-brand ring-brand/20",
                    )}
                  >
                    {t.owner === "client" ? <UserRound /> : <Users />}
                    {t.owner === "client" ? "Client" : teamLabel}
                  </button>
                  {canEdit && filter === "all" ? (
                    <div className="ml-auto flex shrink-0 @xl:ml-0">
                      <Icon label="Edit task" onClick={() => setEditTask(t)}><Pencil /></Icon>
                      <Icon label="Move task up" disabled={ti === 0 || pending} onClick={() => run({ op: "moveTask", id: t.id, direction: -1 })}><ArrowUp /></Icon>
                      <Icon label="Move task down" disabled={ti === list.length - 1 || pending} onClick={() => run({ op: "moveTask", id: t.id, direction: 1 })}><ArrowDown /></Icon>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
            {canEdit ? <AddTask disabled={pending} onAdd={(name, owner) => run({ op: "addTask", phaseId: phase.id, name, owner })} /> : null}
          </ul>
        ) : null}
      </Card>
    );
  };

  return (
    <div className="@container min-w-0 space-y-3" data-project-board>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Whose tasks" className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
          {(
            [
              ["all", "All", null],
              ["team", teamLabel, summary.teamPending.length],
              ["client", "Client", clientOpen],
            ] as const
          ).map(([k, label, n]) => (
            <button key={k} role="tab" aria-selected={filter === k} type="button" onClick={() => setFilter(k)} className={cn("rounded-md px-3 py-1", filter === k ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
              {label}
              {n !== null ? <span className={cn("ml-1.5 text-xs", filter === k ? "text-white/80" : "text-subtle")}>{n}</span> : null}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted">
          {summary.done}/{summary.total} tasks · {summary.percent}%
        </p>
      </div>

      {openRows.map(row)}
      {openRows.length === 0 && phases.length > 0 ? <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">Everything here is done. 🎉</p> : null}
      {phases.length === 0 ? <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">No phases yet. Add one, or start from a template.</p> : null}

      {canEdit && filter === "all" ? (
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => run({ op: "addPhase", name: `Phase ${phases.length + 1}` })}>
          <Plus /> Add phase
        </Button>
      ) : null}

      {doneRows.length ? (
        <div className="pt-2">
          <button type="button" onClick={() => setShowDone(!showDone)} className="flex items-center gap-1 text-sm font-medium text-muted hover:text-ink" aria-expanded={showDone}>
            <ChevronDown className={cn("size-4 transition-transform", showDone && "rotate-180")} /> Completed ({doneRows.length})
          </button>
          {showDone ? <div className="mt-3 space-y-3">{doneRows.map(row)}</div> : null}
        </div>
      ) : null}

      <Sheet open={!!editTask} onOpenChange={(o) => !o && setEditTask(null)} title="Task">
        {editTask ? (
          <TaskForm
            key={editTask.id}
            task={editTask}
            pending={pending}
            teamLabel={teamLabel}
            onSave={(v) => run({ op: "updateTask", id: editTask.id, ...v }, () => setEditTask(null))}
            onDelete={() => confirm("Delete this task?") && run({ op: "deleteTask", id: editTask.id }, () => setEditTask(null))}
          />
        ) : null}
      </Sheet>
      <Sheet open={!!editPhase} onOpenChange={(o) => !o && setEditPhase(null)} title="Phase">
        {editPhase ? (
          <PhaseForm
            key={editPhase.id}
            phase={editPhase}
            pending={pending}
            onSave={(v) => run({ op: "updatePhase", id: editPhase.id, ...v }, () => setEditPhase(null))}
            onDelete={() => confirm(`Delete “${editPhase.name}” and its tasks?`) && run({ op: "deletePhase", id: editPhase.id }, () => setEditPhase(null))}
          />
        ) : null}
      </Sheet>
    </div>
  );
}

function DueLine({ s }: { s: PhaseSummary }) {
  if (s.status === "done") return s.completedAt ? <span className="text-xs text-success">Finished {formatProjectDate(s.completedAt)}</span> : null;
  if (s.dueDate)
    return (
      <span className={cn("inline-flex items-center gap-1 text-xs", s.overdue ? "font-medium text-danger" : "text-muted")}>
        <CalendarClock className="size-3.5" />
        {s.dueKind === "submit" ? "Send for approval by" : s.overdue ? "Was due" : "Due"} {formatProjectDate(s.dueDate)}
      </span>
    );
  if (s.dueHint)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted">
        <CalendarClock className="size-3.5" /> {s.dueHint}
      </span>
    );
  return null;
}

function AddTask({ onAdd, disabled }: { onAdd: (name: string, owner: "team" | "client") => void; disabled: boolean }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState<"team" | "client">("team");
  return (
    <li className="px-4 py-2">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onAdd(name, owner);
          setName("");
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a task…" aria-label="New task" className="h-8 min-w-0 flex-1 @max-md:basis-full" />
        <Select value={owner} onChange={(e) => setOwner(e.target.value as "team" | "client")} aria-label="Who does it" className="h-8 w-28 py-1">
          <option value="team">Team</option>
          <option value="client">Client</option>
        </Select>
        <Button size="sm" variant="secondary" type="submit" disabled={disabled || !name.trim()}>
          <Plus /> Add
        </Button>
      </form>
    </li>
  );
}

function TaskForm({ task, pending, teamLabel, onSave, onDelete }: { task: BoardTask; pending: boolean; teamLabel: string; onSave: (v: { name: string; owner: "team" | "client"; isOnboarding: boolean; isApproval: boolean }) => void; onDelete: () => void }) {
  const [v, setV] = useState({ name: task.name, owner: (task.owner === "client" ? "client" : "team") as "team" | "client", isOnboarding: task.isOnboarding, isApproval: task.isApproval });
  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="tn">Task</Label>
        <Input id="tn" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      </div>
      <div>
        <Label htmlFor="to">Who does it</Label>
        <Select id="to" value={v.owner} onChange={(e) => setV({ ...v, owner: e.target.value as "team" | "client" })}>
          <option value="team">{teamLabel}</option>
          <option value="client">Client</option>
        </Select>
      </div>
      {v.owner === "client" ? (
        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={v.isOnboarding} onChange={(e) => setV({ ...v, isOnboarding: e.target.checked })} />
            <span>
              <span className="font-medium text-ink">Onboarding step</span>
              <span className="block text-muted">The client finishes these before work starts. Due dates count from the last one.</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={v.isApproval} onChange={(e) => setV({ ...v, isApproval: e.target.checked })} />
            <span>
              <span className="font-medium text-ink">Client approval</span>
              <span className="block text-muted">The client signs off on the work listed before it. The project shows “Pending client approval” until they do.</span>
            </span>
          </label>
        </div>
      ) : null}
      <div className="flex justify-between gap-2 border-t border-line pt-4">
        <Button variant="ghost" className="text-danger" onClick={onDelete}>
          <Trash2 /> Delete
        </Button>
        <Button disabled={pending} onClick={() => onSave(v)}>
          {pending ? <Loader2 className="animate-spin" /> : null} Save
        </Button>
      </div>
    </div>
  );
}

function PhaseForm({ phase, pending, onSave, onDelete }: { phase: BoardPhase; pending: boolean; onSave: (v: { name: string; dueAfter: "onboarding" | "approval" | null; dueDays: number | null }) => void; onDelete: () => void }) {
  const [name, setName] = useState(phase.name);
  const [dueAfter, setDueAfter] = useState<"" | "onboarding" | "approval">((phase.dueAfter as "onboarding" | "approval" | null) ?? "");
  const [dueDays, setDueDays] = useState(phase.dueDays ?? 3);
  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="pn">Phase name</Label>
        <Input id="pn" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="pd" hint="Saturdays and Sundays are skipped">Due date</Label>
        <div className="flex flex-wrap items-center gap-2">
          {dueAfter ? <Input type="number" min={0} max={90} value={dueDays} onChange={(e) => setDueDays(Number(e.target.value))} aria-label="Business days" className="w-20" /> : null}
          <Select id="pd" value={dueAfter} onChange={(e) => setDueAfter(e.target.value as "" | "onboarding" | "approval")} className="w-auto flex-1">
            <option value="">No due date</option>
            <option value="onboarding">business days after onboarding is complete</option>
            <option value="approval">business days after the client approves</option>
          </Select>
        </div>
      </div>
      <div className="flex justify-between gap-2 border-t border-line pt-4">
        <Button variant="ghost" className="text-danger" onClick={onDelete}>
          <Trash2 /> Delete phase
        </Button>
        <Button disabled={pending} onClick={() => onSave({ name, dueAfter: dueAfter || null, dueDays: dueAfter ? dueDays : null })}>
          {pending ? <Loader2 className="animate-spin" /> : null} Save
        </Button>
      </div>
    </div>
  );
}

function Icon({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">
      {children}
    </button>
  );
}

function memberName(team: { userId: string; name: string | null; email: string | null }[], id: string) {
  const m = team.find((x) => x.userId === id);
  return m ? m.name || m.email || "Team member" : "Someone who left";
}
