"use client";

import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { BOARD_PROJECT_STATUSES, PROJECT_STATUSES, type ProjectStatus } from "@asr/core/project-templates";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, cn, Select } from "@/components/ui";
import { setProjectStatusAction } from "./actions";

export type BoardProject = {
  id: string;
  subAccountId: string;
  clientName: string;
  name: string;
  funnel: string | null;
  status: string;
  stageLabel: string;
  stageTone: "neutral" | "brand" | "success" | "warning" | "danger";
  percent: number;
  clientPending: number;
  overdue: boolean;
  nextDue: string | null;
  manager: string | null;
};

const label = (s: string) => PROJECT_STATUSES.find((x) => x.value === s)?.label ?? s;

/** The agency's project board: one column per status; drag a card (or use its menu) to move it. */
export function ProjectsBoard({ agencyId, peekBase, projects: initial }: { agencyId: string; peekBase: string; projects: BoardProject[] }) {
  const [projects, setProjects] = useState(initial);
  const [, start] = useTransition();
  const dndId = useId();
  useEffect(() => setProjects(initial), [initial]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const move = (id: string, to: string) => {
    const p = projects.find((x) => x.id === id);
    if (!p || p.status === to) return;
    const before = projects;
    setProjects(projects.map((x) => (x.id === id ? { ...x, status: to } : x)));
    start(async () => {
      const r = await setProjectStatusAction(agencyId, p.subAccountId, p.id, to);
      if (!r.ok) {
        setProjects(before);
        toast.error(r.error);
      } else if (to === "archived") toast.success(`Archived ${p.clientName}'s project. It's in the Archived tab.`);
    });
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (e.over) move(String(e.active.id), String(e.over.id));
  };

  return (
    <DndContext id={dndId} sensors={sensors} onDragEnd={onDragEnd}>
      <div className="-mx-4 overflow-x-auto px-4 pb-2 lg:mx-0 lg:px-0">
        <div className="grid min-w-[1080px] grid-cols-6 gap-3">
          {BOARD_PROJECT_STATUSES.map((s) => (
            <Column key={s} status={s} projects={projects.filter((p) => p.status === s)} onMove={move} peekBase={peekBase} />
          ))}
        </div>
      </div>
    </DndContext>
  );
}

function Column({ status, projects, onMove, peekBase }: { status: ProjectStatus; projects: BoardProject[]; onMove: (id: string, to: string) => void; peekBase: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section ref={setNodeRef} aria-label={label(status)} className={cn("flex min-h-48 flex-col gap-2 rounded-xl bg-surface-muted/70 p-2 ring-1 ring-line", isOver && "bg-brand-soft")}>
      <h3 className="flex items-center gap-2 px-1 pt-1 text-sm font-semibold text-ink">
        {label(status)} <span className="rounded-full bg-surface px-1.5 text-xs font-medium text-muted ring-1 ring-line">{projects.length}</span>
      </h3>
      {projects.map((p) => <Card key={p.id} project={p} onMove={onMove} peekBase={peekBase} />)}
    </section>
  );
}

function Card({ project: p, onMove, peekBase }: { project: BoardProject; onMove: (id: string, to: string) => void; peekBase: string }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: p.id });
  return (
    <article ref={setNodeRef} className={cn("rounded-lg border border-line bg-surface p-3 shadow-xs", isDragging && "opacity-40")}>
      <div {...listeners} {...attributes} className="cursor-grab touch-none active:cursor-grabbing" aria-roledescription="Draggable project" aria-label={`${p.clientName}: ${p.name}`}>
        <Link href={`${peekBase}${p.id}`} scroll={false} className="block truncate text-sm font-medium text-ink hover:text-brand" title={p.clientName}>
          {p.clientName}
        </Link>
        <p className="truncate text-xs text-muted" title={p.name}>{[p.name, p.funnel].filter(Boolean).join(" · ")}</p>
        <div className="mt-2 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${p.percent}%` }} /></div>
          <span className="text-xs tabular-nums text-muted">{p.percent}%</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <Badge tone={p.stageTone}>{p.stageLabel}</Badge>
          {p.clientPending ? <span>{p.clientPending} with client</span> : null}
          {p.nextDue ? <span className={cn(p.overdue && "font-medium text-danger")}>{p.overdue ? "Overdue · " : "Due "}{p.nextDue}</span> : null}
        </div>
        {p.manager ? <p className="mt-1 truncate text-xs text-subtle">{p.manager}</p> : null}
      </div>
      {/* Dragging isn't the only way: keyboard and screen reader users move a project here. */}
      <Select aria-label={`Move ${p.clientName}'s project`} value={p.status} onChange={(e) => onMove(p.id, e.target.value)} className="mt-2 h-8 py-1 text-xs">
        {PROJECT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </Select>
    </article>
  );
}
