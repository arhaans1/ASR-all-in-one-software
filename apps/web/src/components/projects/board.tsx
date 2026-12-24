"use client";

import { noteLinkParts } from "@asr/core/note-format";
import { buildJourney, phaseTitle } from "@asr/core/project-journey";
import { projectSchedule, shortProjectDate, summarizeProject, taskDates, waitingFor, type PhaseSummary, type ScheduledPhase } from "@asr/core/project-progress";
import { ArrowDown, ArrowUp, Check, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, Filter as FilterIcon, Loader2, Lock, MoreHorizontal, Pencil, Plus, Trash2, UserRound, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useOptimistic, useState, useTransition, type ComponentProps } from "react";
import { toast } from "sonner";
import { Avatar, Badge, Button, buttonClass, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator, Sheet } from "@/components/ui/overlay";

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
type Person = { userId: string; name: string | null; email: string | null };
const nameOf = (m: Person) => m.name || m.email || "Team member";

/**
 * The project's tasks (docs/PROJECTS.md "Dashboard tabs"), one card: whose tasks (All, Team, Client), a filter, "+ New task", then the
 * phases in project order. The phase in hand is open at the top; later ones wait below it (on a template project their
 * tasks can't be ticked until the phase above is done), and finished ones move to "Completed" at the bottom. Dates come
 * from the project's calendar (taskDates), the same as the Road to launch. Clients get it read-only.
 */
export function ProjectBoard({
  phases: serverPhases,
  canEdit,
  sequential,
  onOp,
  createdAt,
  teamLabel = "Team",
  team,
}: {
  phases: BoardPhase[];
  canEdit: boolean;
  sequential: boolean;
  onOp: (op: Op) => Promise<{ ok: true; data: string } | { ok?: false; error: string }>;
  /** When the project was made: where its calendar starts. */
  createdAt: Date | string;
  /** The badge on the agency's own tasks, e.g. "ASR Team". */
  teamLabel?: string;
  /** The agency team: a team task's badge opens "Assign to" (the task then shows on that person's board). */
  team?: Person[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [filter, setFilter] = useState<Filter>("all");
  const [who, setWho] = useState<string | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [showDone, setShowDone] = useState(false);
  const [editTask, setEditTask] = useState<BoardTask | null>(null);
  const [editPhase, setEditPhase] = useState<BoardPhase | null>(null);
  const [adding, setAdding] = useState(false);

  // Ticks show at once; the server's answer replaces them (or rolls them back on error).
  const [ticks, setTick] = useOptimistic<Record<string, boolean>, { id: string; done: boolean }>({}, (s, a) => ({ ...s, [a.id]: a.done }));
  const [assigned, setAssigned] = useOptimistic<Record<string, string | null>, { id: string; assigneeId: string | null }>({}, (s, a) => ({ ...s, [a.id]: a.assigneeId }));
  const phases = serverPhases.map((p) => ({
    ...p,
    tasks: p.tasks.map((t) => ({ ...t, ...(t.id in ticks ? { done: ticks[t.id]!, completedAt: ticks[t.id] ? (t.completedAt ?? new Date()) : null } : {}), ...(t.id in assigned ? { assigneeId: assigned[t.id]! } : {}) })),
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
  /** "+ New task": into the phase picked, or a first phase when the project has none yet. */
  const addTask = (v: { name: string; phaseId: string; owner: "team" | "client"; assigneeId: string | null }) =>
    start(async () => {
      let phaseId = v.phaseId;
      if (!phaseId) {
        const made = await onOp({ op: "addPhase", name: "Phase 1" });
        if (!made.ok) return void toast.error(made.error);
        phaseId = made.data;
      }
      const res = await onOp({ op: "addTask", phaseId, name: v.name, owner: v.owner });
      if (!res.ok) return void toast.error(res.error);
      if (v.owner === "team" && v.assigneeId) {
        const a = await onOp({ op: "assignTask", id: res.data, assigneeId: v.assigneeId });
        if (!a.ok) toast.error(a.error);
      }
      setAdding(false);
      setOpen((o) => ({ ...o, [phaseId]: true }));
      router.refresh();
    });

  const summary = summarizeProject(phases);
  const journey = buildJourney(summary, new Date(), createdAt);
  const dates = taskDates(summary, createdAt);
  const phaseEnds = new Map(projectSchedule(summary, createdAt).map((p) => [p.id, p]));
  const allTasks = phases.flatMap((p) => p.tasks);
  const byId = new Map(summary.phases.map((p) => [p.id, p]));
  const filtering = filter !== "all" || who !== null || hideDone;
  const matches = (t: BoardTask) =>
    (filter === "all" || (filter === "client" ? t.owner === "client" : t.owner !== "client")) &&
    (who === null || (t.owner !== "client" && (who === "none" ? !t.assigneeId : t.assigneeId === who))) &&
    (!hideDone || !t.done);
  const isDone = (p: BoardPhase) => p.tasks.length > 0 && p.tasks.every((t) => t.done);
  const ordered = [...phases].sort((a, b) => a.position - b.position);
  const shown = ordered.filter((p) => !filtering || p.tasks.some(matches));
  const openRows = shown.filter((p) => !isDone(p));
  const doneRows = shown.filter(isDone);
  const focusId = ordered.find((p) => !isDone(p) && p.tasks.length > 0)?.id ?? openRows[0]?.id ?? null;
  const nextId = ordered.slice(ordered.findIndex((p) => p.id === focusId) + 1).find((p) => !isDone(p) && p.tasks.length > 0)?.id ?? null;
  /** On a template project the phases go one after another: later ones can be looked at and planned, not ticked. */
  const waits = (p: BoardPhase) => sequential && p.id !== focusId && !isDone(p);
  const isOpen = (p: BoardPhase) => open[p.id] ?? (p.id === focusId || (filtering && !isDone(p)));
  const clientOpen = allTasks.filter((t) => t.owner === "client" && !t.done).length;
  const doneTasks = doneRows.reduce((n, p) => n + p.tasks.length, 0);

  const row = (phase: BoardPhase) => {
    const s = byId.get(phase.id);
    const expanded = isOpen(phase);
    const done = isDone(phase);
    const wait = waits(phase);
    const tasks = [...phase.tasks].sort((a, b) => a.position - b.position);
    const ticked = tasks.filter((t) => t.done).length;
    const percent = tasks.length ? Math.round((ticked / tasks.length) * 100) : 0;
    const idx = ordered.findIndex((p) => p.id === phase.id);
    const status = done ? null : s?.status === "awaiting" ? (["Waiting for approval", "warning"] as const) : s?.overdue ? (["Overdue", "danger"] as const) : phase.id === focusId || s?.status === "active" ? (["In progress", "success"] as const) : phase.id === nextId ? (["Up next", "neutral"] as const) : tasks.length ? (["Upcoming", "neutral"] as const) : null;
    return (
      <section key={phase.id} aria-label={phase.name} data-phase={phase.name} className="border-t border-line">
        <div className="flex items-center gap-1 py-2 pr-2 pl-2 @lg:pr-3 @lg:pl-3">
          <button type="button" aria-expanded={expanded} onClick={() => setOpen({ ...open, [phase.id]: !expanded })} className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-surface-muted/60 @lg:items-center">
            {expanded ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted @lg:mt-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted @lg:mt-0" />}
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 text-sm font-semibold break-words text-ink">{phaseTitle(phase, journey)}</span>
              <span className="text-xs whitespace-nowrap text-muted tabular-nums">
                {ticked} of {tasks.length} done{ticked && !done ? ` · ${percent}%` : ""}
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 @lg:ml-auto">
                {status ? <Badge tone={status[1]} className="rounded-full px-2">{status[0]}</Badge> : null}
                <DueLine s={s} end={phaseEnds.get(phase.id)} />
              </span>
            </span>
          </button>
          {canEdit ? (
            <DropdownMenu trigger={<MoreButton label={`Phase options: ${phase.name}`} />}>
              <DropdownItem onSelect={() => setEditPhase(phase)}><Pencil /> Edit phase</DropdownItem>
              <DropdownItem disabled={idx === 0 || pending} onSelect={() => run({ op: "movePhase", id: phase.id, direction: -1 })}><ArrowUp /> Move up</DropdownItem>
              <DropdownItem disabled={idx === ordered.length - 1 || pending} onSelect={() => run({ op: "movePhase", id: phase.id, direction: 1 })}><ArrowDown /> Move down</DropdownItem>
              <DropdownSeparator />
              <DropdownItem danger onSelect={() => confirm(`Delete “${phase.name}” and its tasks?`) && run({ op: "deletePhase", id: phase.id })}><Trash2 /> Delete phase</DropdownItem>
            </DropdownMenu>
          ) : null}
        </div>
        {expanded ? (
          <>
            {tasks.length && !done ? (
              <div className="mx-4 h-1 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                <div className="h-full rounded-full bg-success transition-[width] duration-300" style={{ width: `${percent}%` }} />
              </div>
            ) : null}
            {wait && canEdit && tasks.some((t) => !t.done) ? <p className="px-4 pt-2 text-xs text-muted"><Lock className="mr-1 inline size-3 align-[-1px]" />Tasks here can be ticked once the phase above is done.</p> : null}
            <ul className="divide-y divide-line pt-1">
              {tasks.filter(matches).map((t) => taskRow(t, tasks, wait))}
              {canEdit && !filtering ? <AddTask disabled={pending} onAdd={(name, owner) => run({ op: "addTask", phaseId: phase.id, name, owner })} /> : null}
              {!tasks.length && !canEdit ? <li className="px-4 py-3 text-sm text-muted">No tasks yet.</li> : null}
            </ul>
          </>
        ) : null}
      </section>
    );
  };

  const taskRow = (t: BoardTask, list: BoardTask[], wait: boolean) => {
    const before = waitingFor(t, allTasks);
    const date = dates.get(t.id);
    const at = list.findIndex((x) => x.id === t.id);
    const when = date ? (
      <span title={date.kind === "done" ? "Done" : date.kind === "estimate" ? "Estimate" : date.overdue ? "Was due" : "Due"} className={cn("text-xs whitespace-nowrap tabular-nums", date.overdue ? "font-medium text-danger" : "text-muted")}>
        {date.kind === "estimate" ? "~" : ""}
        {shortProjectDate(date.date)}
      </span>
    ) : null;
    return (
      // The list's own width decides (a phone, or beside the notes): narrow, the date goes under the name.
      <li key={t.id} data-task-row className="group flex items-start gap-x-2.5 py-2 pr-2 pl-4 hover:bg-surface-muted/40 @lg:items-center @lg:gap-x-3 @lg:pr-3">
        <input
          type="checkbox"
          className="mt-0.5 size-[18px] shrink-0 accent-[var(--success)] @lg:mt-0"
          checked={t.done}
          disabled={!canEdit || pending || (!t.done && (wait || !!before))}
          title={!canEdit || t.done ? undefined : wait ? "Finish the phase above first" : before ? `After “${before.name}”` : undefined}
          aria-label={`Done: ${t.name}`}
          onChange={(e) => run({ op: "setDone", id: t.id, done: e.target.checked })}
        />
        <div className="min-w-0 flex-1">
          <p className={cn("text-sm break-words", t.done ? "text-muted line-through" : "text-ink")}><TaskName name={t.name} /></p>
          {before ? (
            <p className="mt-0.5 text-xs text-muted">
              <Lock className="mr-1 inline size-3 align-[-1px]" />After “{before.name}”
            </p>
          ) : null}
          {when ? <p className="mt-0.5 leading-none @lg:hidden">{when}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1 @lg:gap-2" data-task-controls>
          <OwnerBadge
            task={t}
            teamLabel={teamLabel}
            team={team}
            canEdit={canEdit}
            pending={pending}
            onAssign={(assigneeId) => run({ op: "assignTask", id: t.id, assigneeId })}
            onOwner={(owner) => run({ op: "updateTask", id: t.id, name: t.name, owner, isOnboarding: t.isOnboarding, isApproval: t.isApproval })}
          />
          <span className="hidden w-14 text-right @lg:inline-block">{when}</span>
          {canEdit ? (
            <DropdownMenu trigger={<MoreButton label={`Task options: ${t.name}`} />}>
              <DropdownItem onSelect={() => setEditTask(t)}><Pencil /> Edit task</DropdownItem>
              <DropdownItem disabled={at === 0 || pending} onSelect={() => run({ op: "moveTask", id: t.id, direction: -1 })}><ArrowUp /> Move up</DropdownItem>
              <DropdownItem disabled={at === list.length - 1 || pending} onSelect={() => run({ op: "moveTask", id: t.id, direction: 1 })}><ArrowDown /> Move down</DropdownItem>
              <DropdownSeparator />
              <DropdownItem danger onSelect={() => confirm("Delete this task?") && run({ op: "deleteTask", id: t.id })}><Trash2 /> Delete</DropdownItem>
            </DropdownMenu>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <section aria-label="Tasks" className="@container min-w-0 overflow-hidden rounded-2xl border border-line bg-surface shadow-xs" data-project-board>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <h3 className="text-base font-semibold text-ink">Tasks</h3>
        <div role="tablist" aria-label="Whose tasks" className="flex min-w-0 flex-wrap gap-1.5 text-sm @max-lg:order-last @max-lg:basis-full">
          {(
            [
              ["all", "All", summary.total],
              ["team", "Team", summary.teamPending.length],
              ["client", "Client", clientOpen],
            ] as const
          ).map(([k, label, n]) => (
            <button key={k} role="tab" aria-selected={filter === k} type="button" onClick={() => setFilter(k)} title={k === "all" ? "Every task" : `${n} still open`} className={cn("rounded-full border px-3 py-1 text-xs font-medium", filter === k ? "border-ink bg-ink text-surface" : "border-line text-muted hover:text-ink")}>
              {label} <span className="ml-1 tabular-nums opacity-75">{n}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu
            className="min-w-56"
            trigger={
              <button type="button" className={buttonClass("secondary", "sm", cn("@max-md:px-2", (who || hideDone) && "border-brand text-brand"))} data-task-filter={who || hideDone ? "on" : "off"}>
                <FilterIcon /> <span className="@max-md:sr-only">Filter</span>
              </button>
            }
          >
            <DropdownItem keepOpen onSelect={() => setHideDone(!hideDone)}><Tick on={hideDone} /> Hide done tasks</DropdownItem>
            {team ? (
              <>
                <DropdownSeparator />
                <DropdownLabel>Assigned to</DropdownLabel>
                <DropdownItem keepOpen onSelect={() => setWho(null)}><Tick on={who === null} /> Anyone</DropdownItem>
                <DropdownItem keepOpen onSelect={() => setWho("none")}><Tick on={who === "none"} /> No one yet</DropdownItem>
                {team.map((m) => <DropdownItem key={m.userId} keepOpen onSelect={() => setWho(m.userId)}><Tick on={who === m.userId} /> {nameOf(m)}</DropdownItem>)}
              </>
            ) : null}
          </DropdownMenu>
          {canEdit ? (
            <Button variant="secondary" size="sm" className="@max-md:px-2" onClick={() => setAdding(true)}>
              <Plus /> <span className="@max-md:sr-only">New task</span>
            </Button>
          ) : null}
        </div>
      </div>

      {openRows.map(row)}
      {phases.length === 0 ? <p className="border-t border-line p-6 text-center text-sm text-muted">No phases yet. {canEdit ? "Add one, or start from a template." : ""}</p> : null}
      {phases.length > 0 && !openRows.length && (filtering ? !doneRows.length : true) ? <p className="border-t border-line p-6 text-center text-sm text-muted">{filtering ? "No tasks match." : "Everything here is done. 🎉"}</p> : null}

      {doneRows.length ? (
        <div className="border-t border-line bg-success/[0.03]">
          <button type="button" onClick={() => setShowDone(!showDone)} className="flex w-full items-center gap-2 px-3.5 py-3 text-left text-sm font-medium text-muted hover:text-ink @lg:px-[1.125rem]" aria-expanded={showDone}>
            {showDone ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            <CheckCircle2 className="size-4 text-success" /> Completed ({doneRows.length} {doneRows.length === 1 ? "phase" : "phases"} · {doneTasks} {doneTasks === 1 ? "task" : "tasks"})
          </button>
          {showDone ? doneRows.map(row) : null}
        </div>
      ) : null}

      {canEdit && !filtering ? (
        <div className="border-t border-line px-3 py-2">
          <Button variant="ghost" size="sm" className="px-2" disabled={pending} onClick={() => run({ op: "addPhase", name: `Phase ${phases.length + 1}` })}>
            <Plus /> Add phase
          </Button>
        </div>
      ) : null}

      <Dialog open={adding} onOpenChange={setAdding} title="New task">
        {adding ? <NewTask phases={ordered} title={(p) => phaseTitle(p, journey)} phaseId={focusId ?? ordered[0]?.id ?? ""} team={team} teamLabel={teamLabel} pending={pending} onSave={addTask} onCancel={() => setAdding(false)} /> : null}
      </Dialog>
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
    </section>
  );
}

const Tick = ({ on }: { on: boolean }) => <Check className={cn("text-brand!", !on && "invisible")} aria-label={on ? "On" : undefined} />;

/** A task's name with its links open to click: "[sales page draft](https://…)" or a plain address. */
function TaskName({ name }: { name: string }) {
  return (
    <>
      {noteLinkParts(name).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-brand underline underline-offset-2 hover:no-underline">
            {p.text === p.href || /^www\./i.test(p.text) ? shortUrl(p.text) : p.text}
            <ExternalLink className="ml-0.5 inline size-3 align-[-1px]" aria-hidden />
          </a>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
const shortUrl = (url: string) => {
  const s = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  return s.length > 44 ? `${s.slice(0, 42)}…` : s;
};

/** Who a task is with: the team (with the person it's assigned to; the badge opens "Assign to") or the client. */
function OwnerBadge({ task: t, team, teamLabel, canEdit, pending, onAssign, onOwner }: {
  task: BoardTask;
  team?: Person[];
  teamLabel: string;
  canEdit: boolean;
  pending: boolean;
  onAssign: (id: string | null) => void;
  onOwner: (owner: "team" | "client") => void;
}) {
  const client = t.owner === "client";
  const person = !client && t.assigneeId && team ? team.find((m) => m.userId === t.assigneeId) : undefined;
  const name = person ? nameOf(person) : !client && t.assigneeId && team ? "Someone who left" : null;
  const look = cn(
    "inline-flex h-6 max-w-44 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap",
    client ? "bg-warning/10 text-warning-strong" : "bg-brand-soft text-brand",
    name && "pl-0.5",
  );
  const inside = (
    <>
      {client ? <UserRound className="size-3" aria-hidden /> : name ? <Avatar name={name} size="xs" /> : <Users className="size-3" aria-hidden />}
      <span className="truncate">{client ? (t.isApproval ? "Client · Approval" : "Client") : teamLabel}</span>
    </>
  );
  if (!canEdit) return <span className={look} title={name ?? undefined}>{inside}</span>;
  return (
    <DropdownMenu
      className="min-w-56"
      trigger={
        <button type="button" disabled={pending} className={cn(look, "hover:ring-1 hover:ring-current/30 hover:ring-inset")} aria-label={`Assign: ${t.name}`} title={client ? "With the client" : (name ?? "No one yet")} data-owner={client ? "client" : "team"} data-assignee={name ?? ""}>
          {inside}
        </button>
      }
    >
      {!client && team ? (
        <>
          <DropdownLabel>Assign to</DropdownLabel>
          <DropdownItem onSelect={() => onAssign(null)}><Tick on={!t.assigneeId} /> No one yet</DropdownItem>
          {team.map((m) => <DropdownItem key={m.userId} onSelect={() => onAssign(m.userId)}><Tick on={t.assigneeId === m.userId} /> {nameOf(m)}</DropdownItem>)}
          <DropdownSeparator />
        </>
      ) : null}
      {client ? <DropdownItem onSelect={() => onOwner("team")}><Users /> Move to our team</DropdownItem> : <DropdownItem onSelect={() => onOwner("client")}><UserRound /> The client does this</DropdownItem>}
    </DropdownMenu>
  );
}

function DueLine({ s, end }: { s: PhaseSummary | undefined; end: ScheduledPhase | undefined }) {
  if (!s) return null;
  const line = "text-xs whitespace-nowrap tabular-nums";
  if (s.status === "done") return s.completedAt ? <span className={cn(line, "text-success-strong")}>Finished {shortProjectDate(s.completedAt)}</span> : null;
  if (s.dueDate) return <span className={cn(line, s.overdue ? "font-medium text-danger" : "text-muted")}>{s.dueKind === "submit" ? "For approval by" : s.overdue ? "Was due" : "Due"} {shortProjectDate(s.dueDate)}</span>;
  return end ? <span className={cn(line, "text-muted")} title={s.dueHint ?? "Estimate"}>Due ~{shortProjectDate(end.end)}</span> : null;
}

/** A quiet line at the end of a phase: type a task, Enter adds it (more can follow). */
function AddTask({ onAdd, disabled }: { onAdd: (name: string, owner: "team" | "client") => void; disabled: boolean }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState<"team" | "client">("team");
  return (
    <li className="py-1.5 pr-2 pl-4 @lg:pr-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onAdd(name, owner);
          setName("");
        }}
      >
        <Plus className="size-4 shrink-0 text-subtle" aria-hidden />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a task…" aria-label="New task" maxLength={300} className="h-8 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-subtle max-lg:text-base" />
        {name.trim() ? (
          <span className="ml-auto flex items-center gap-2">
            <Select value={owner} onChange={(e) => setOwner(e.target.value as "team" | "client")} aria-label="Who does it" className="h-8 w-28 py-1">
              <option value="team">Team</option>
              <option value="client">Client</option>
            </Select>
            <Button size="sm" variant="secondary" type="submit" disabled={disabled}>Add</Button>
          </span>
        ) : null}
      </form>
    </li>
  );
}

function NewTask({ phases, title, phaseId, team, teamLabel, pending, onSave, onCancel }: {
  phases: BoardPhase[];
  title: (p: BoardPhase) => string;
  phaseId: string;
  team?: Person[];
  teamLabel: string;
  pending: boolean;
  onSave: (v: { name: string; phaseId: string; owner: "team" | "client"; assigneeId: string | null }) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState({ name: "", phaseId, who: "team" });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.name.trim()) onSave({ name: v.name, phaseId: v.phaseId, owner: v.who === "client" ? "client" : "team", assigneeId: v.who === "client" || v.who === "team" ? null : v.who });
      }}
    >
      <div>
        <Label htmlFor="nt-name" hint="a link in it can be clicked">Task</Label>
        <Input id="nt-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={300} autoFocus required />
      </div>
      {phases.length ? (
        <div>
          <Label htmlFor="nt-phase">Phase</Label>
          <Select id="nt-phase" value={v.phaseId} onChange={(e) => setV({ ...v, phaseId: e.target.value })}>
            {phases.map((p) => <option key={p.id} value={p.id}>{title(p)}</option>)}
          </Select>
        </div>
      ) : null}
      <div>
        <Label htmlFor="nt-who">Assign to</Label>
        <Select id="nt-who" value={v.who} onChange={(e) => setV({ ...v, who: e.target.value })}>
          <option value="team">{teamLabel} (no one yet)</option>
          {team?.map((m) => <option key={m.userId} value={m.userId}>{nameOf(m)}</option>)}
          <option value="client">Client</option>
        </Select>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending || !v.name.trim()}>{pending ? <Loader2 className="animate-spin" /> : null} Add task</Button>
      </div>
    </form>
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

/** The ⋯ button of a phase or a task. Takes the menu's own props (DropdownMenu clones them onto it). */
function MoreButton({ label, ...props }: { label: string } & ComponentProps<"button">) {
  return (
    <button {...props} type="button" aria-label={label} title="More" className="shrink-0 rounded-md p-1.5 text-subtle hover:bg-surface-muted hover:text-ink">
      <MoreHorizontal className="size-4" />
    </button>
  );
}
