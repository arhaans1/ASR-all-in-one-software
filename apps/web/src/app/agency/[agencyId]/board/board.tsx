"use client";

import { DndContext, PointerSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import type { TeamTaskStatus } from "@asr/core";
import { Archive, ArrowRightLeft, CalendarDays, ChevronDown, FolderKanban, Plus, RotateCcw, Trash2, UserMinus } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, cn, DateField, Input, Label, Select, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { addTeamTaskAction, archiveTeamTasksAction, deleteTeamTaskAction, handTeamTaskAction, moveTeamTaskAction, previousDoneAction, saveTeamTaskAction, unassignTeamTaskAction, type PreviousDoneItem } from "./actions";

type Opt = { id: string; name: string };
type Task = {
  id: string;
  title: string;
  notes: string;
  status: string;
  position: number;
  dueOn: string | null;
  subAccountId: string | null;
  clientName: string | null;
  createdBy: string | null;
  createdByName: string | null;
  completedAt: string | null;
  /** A project task's card: kept in step with the task on its project. */
  projectTaskId: string | null;
  projectId: string | null;
  projectName: string | null;
  phaseName: string | null;
};

const COLUMNS: { key: TeamTaskStatus; label: string }[] = [
  { key: "todo", label: "To do" },
  { key: "doing", label: "Doing" },
  { key: "done", label: "Done" },
];
const noSubscribe = () => () => {};
/**
 * Today in the viewer's own time zone (YYYY-MM-DD), not UTC: in India a UTC date is yesterday until 5:30 am. The server
 * can't know it, so it's null until the page has hydrated (overdue shows then; the two renders never disagree).
 */
const useToday = () => useSyncExternalStore(noSubscribe, () => new Date().toLocaleDateString("en-CA"), () => null);
/** A due date is a calendar day: read and shown as that day in UTC, so it's the same day on every device. */
const DUE = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
const DONE_ON = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
/** A project task opens its client's Projects & Tasks in the Client Hub (docs/COMM-HUB.md "Projects in the Client Hub"). */
const projectHref = (agencyId: string, t: { projectId: string | null; subAccountId?: string | null }) =>
  t.projectId && t.subAccountId ? `/agency/${agencyId}/chat?c=${t.subAccountId}&tab=projects&project=${t.projectId}` : t.projectId ? `/agency/${agencyId}/projects?open=${t.projectId}` : null;

export function TeamBoardView({ agencyId, boardUserId, me, canSeeAll, team, clients, tasks: initial, previousDone, doneDays }: { agencyId: string; boardUserId: string; me: string; canSeeAll: boolean; team: Opt[]; clients: Opt[]; tasks: Task[]; previousDone: number; doneDays: number }) {
  const router = useRouter();
  const [tasks, setTasks] = useState(initial);
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  const [, start] = useTransition();
  useEffect(() => setTasks(initial), [initial]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }));

  const onDragEnd = (e: DragEndEvent) => {
    const id = String(e.active.id);
    const to = e.over?.id as TeamTaskStatus | undefined;
    const task = tasks.find((x) => x.id === id);
    if (!task || !to || task.status === to) return;
    const position = Math.min(0, ...tasks.filter((x) => x.status === to).map((x) => x.position)) - 1;
    const before = tasks;
    setTasks(tasks.map((x) => (x.id === id ? { ...x, status: to, position } : x)));
    start(async () => {
      const r = await moveTeamTaskAction(agencyId, id, to, position);
      if (!r.ok) {
        setTasks(before);
        toast.error(r.error);
      } else if (task.projectTaskId && (to === "done" || task.status === "done")) {
        toast.success(to === "done" ? "Ticked on the project." : "Unticked on the project.");
      }
    });
  };
  const doneCount = tasks.filter((x) => x.status === "done").length;
  const archiveDone = () =>
    start(async () => {
      const r = await archiveTeamTasksAction(agencyId, boardUserId);
      if (!r.ok) return void toast.error(r.error);
      setTasks((ts) => ts.filter((x) => x.status !== "done"));
      toast.success(r.data === 1 ? "1 task moved to Previous done." : `${r.data} tasks moved to Previous done.`);
      router.refresh();
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {canSeeAll ? (
          <Select aria-label="Whose board" value={boardUserId} onChange={(e) => router.push(`/agency/${agencyId}/board${e.target.value === me ? "" : `?user=${e.target.value}`}`)} className="w-60">
            {team.map((m) => (
              <option key={m.id} value={m.id}>{m.id === me ? `${m.name} (me)` : m.name}</option>
            ))}
          </Select>
        ) : <span />}
        <Button onClick={() => setEditing("new")}><Plus /> Add task</Button>
      </div>
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="grid gap-3 md:grid-cols-3">
          {COLUMNS.map((c) => (
            <Column
              key={c.key}
              status={c.key}
              label={c.label}
              tasks={tasks.filter((x) => x.status === c.key).sort((a, b) => a.position - b.position)}
              me={me}
              onOpen={setEditing}
              action={
                c.key === "done" && doneCount ? (
                  <Button variant="ghost" size="sm" className="ml-auto h-7 px-2 text-xs" onClick={archiveDone} title="Move every done task to Previous done">
                    <Archive className="size-3.5" /> Archive
                  </Button>
                ) : null
              }
              footer={c.key === "done" ? <p className="px-1 pb-1 text-xs text-muted">Done tasks move to Previous done after {doneDays} days.</p> : null}
            />
          ))}
        </div>
      </DndContext>
      <PreviousDone key={`${previousDone}-${doneCount}`} agencyId={agencyId} boardUserId={boardUserId} count={previousDone} onReopened={() => router.refresh()} />
      <TaskDialog
        key={editing === "new" ? "new" : (editing?.id ?? "none")}
        open={editing !== null}
        task={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        agencyId={agencyId}
        boardUserId={boardUserId}
        me={me}
        team={team}
        clients={clients}
        onDone={() => {
          setEditing(null);
          router.refresh();
        }}
      />
    </div>
  );
}

function Column({ status, label, tasks, me, onOpen, action, footer }: { status: TeamTaskStatus; label: string; tasks: Task[]; me: string; onOpen: (t: Task) => void; action?: React.ReactNode; footer?: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section ref={setNodeRef} aria-label={label} className={cn("flex min-h-40 flex-col gap-2 rounded-xl bg-surface-muted/70 p-2 ring-1 ring-line", isOver && "bg-brand-soft")}>
      <h3 className="flex items-center gap-2 px-1 pt-1 text-sm font-semibold text-ink">
        {label} <span className="rounded-full bg-surface px-1.5 text-xs font-medium text-muted ring-1 ring-line">{tasks.length}</span>
        {action}
      </h3>
      {tasks.map((t) => <Card key={t.id} task={t} me={me} onOpen={() => onOpen(t)} />)}
      {footer}
    </section>
  );
}

function Card({ task: t, me, onOpen }: { task: Task; me: string; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: t.id });
  const today = useToday();
  const overdue = today !== null && t.dueOn && t.status !== "done" && t.dueOn < today;
  return (
    <button ref={setNodeRef} type="button" onClick={onOpen} {...listeners} {...attributes} className={cn("rounded-lg border border-line bg-surface p-3 text-left shadow-xs hover:border-line-strong", isDragging && "opacity-40")}>
      <p className={cn("text-sm font-medium text-ink", t.status === "done" && "text-muted line-through")}>{t.title}</p>
      {t.projectTaskId && t.projectName ? (
        <p className="mt-1 flex items-center gap-1 text-xs text-muted">
          <FolderKanban className="size-3 shrink-0" /> <span className="truncate">{t.projectName}{t.phaseName ? ` · ${t.phaseName}` : ""}</span>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
        {t.projectTaskId && !t.projectName ? <Badge>Project task</Badge> : null}
        {t.clientName ? <Badge>{t.clientName}</Badge> : null}
        {t.dueOn ? (
          <span className={cn("inline-flex items-center gap-1", overdue && "font-medium text-danger")}><CalendarDays className="size-3" /> {DUE.format(new Date(`${t.dueOn}T00:00:00Z`))}</span>
        ) : null}
        {t.createdBy && t.createdBy !== me && t.createdByName ? <span>{t.projectTaskId ? "assigned by" : "from"} {t.createdByName}</span> : null}
      </div>
    </button>
  );
}

function TaskDialog({ open, task, onClose, agencyId, boardUserId, me, team, clients, onDone }: { open: boolean; task: Task | null; onClose: () => void; agencyId: string; boardUserId: string; me: string; team: Opt[]; clients: Opt[]; onDone: () => void }) {
  const [title, setTitle] = useState(task?.title ?? "");
  const [notes, setNotes] = useState(task?.notes ?? "");
  const [dueOn, setDueOn] = useState(task?.dueOn ?? "");
  const [client, setClient] = useState(task?.subAccountId ?? "");
  const [owner, setOwner] = useState(boardUserId);
  const [status, setStatus] = useState<TeamTaskStatus>((task?.status ?? "todo") as TeamTaskStatus);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const data = { title, notes, dueOn, subAccountId: client, status };
      const r = task ? await saveTeamTaskAction(agencyId, task.id, data) : await addTeamTaskAction(agencyId, owner, data);
      if (!r.ok) return void toast.error(r.error);
      if (task && owner !== boardUserId) {
        const h = await handTeamTaskAction(agencyId, task.id, owner);
        if (!h.ok) return void toast.error(h.error);
        toast.success(`Handed to ${team.find((m) => m.id === owner)?.name ?? "your colleague"}.`);
      } else if (!task && owner !== boardUserId) {
        const name = team.find((m) => m.id === owner)?.name;
        toast.success(name ? `Added to ${name}'s board.` : "Added to their board.");
      }
      onDone();
    });
  const remove = () =>
    start(async () => {
      if (!task || !confirm(`Delete the task “${task.title}”? This can't be undone.`)) return;
      const r = await deleteTeamTaskAction(agencyId, task.id);
      if (!r.ok) return void toast.error(r.error);
      onDone();
    });
  const linked = !!task?.projectTaskId;
  const href = task ? projectHref(agencyId, task) : null;
  const unassign = () =>
    start(async () => {
      if (!task || !confirm(`Unassign “${task.title}”? It goes back to unassigned on its project and leaves this board.`)) return;
      const r = await unassignTeamTaskAction(agencyId, task.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Unassigned.");
      onDone();
    });
  const archive = () =>
    start(async () => {
      if (!task) return;
      const r = await archiveTeamTasksAction(agencyId, boardUserId, [task.id]);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Moved to Previous done.");
      onDone();
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={task ? "Task" : "New task"}>
      <div className="space-y-3">
        {linked && task ? (
          <div className="rounded-lg bg-surface-muted/70 p-3 text-sm ring-1 ring-line">
            <p className="font-medium text-ink">{task.title}</p>
            <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
              <FolderKanban className="size-3" />
              {[task.clientName, task.projectName, task.phaseName].filter(Boolean).join(" · ") || "Project task"}
              {href ? <Link href={href} className="ml-1 text-brand hover:underline">Open project</Link> : null}
            </p>
            <p className="mt-1 text-xs text-muted">A project task: moving it to Done ticks it on the project. Rename it on the project.</p>
          </div>
        ) : (
          <div><Label htmlFor="tt-title">Task</Label><Input id="tt-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus placeholder="Edit the VSL script" /></div>
        )}
        <div><Label htmlFor="tt-notes" hint="optional">Notes</Label><Textarea id="tt-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label htmlFor="tt-due" hint="optional">Due</Label><DateField id="tt-due" value={dueOn} onChange={setDueOn} className="w-full" /></div>
          {linked ? null : (
            <div>
              <Label htmlFor="tt-client" hint="optional">Client</Label>
              <Select id="tt-client" value={client} onChange={(e) => setClient(e.target.value)}>
                <option value="">None</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          )}
        </div>
        {/* Dragging isn't the only way: keyboard and screen reader users move a task here. */}
        <div>
          <Label htmlFor="tt-status">Status</Label>
          <Select id="tt-status" value={status} onChange={(e) => setStatus(e.target.value as TeamTaskStatus)}>
            {COLUMNS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="tt-owner">{task ? "Board" : "Put it on"}</Label>
          <Select id="tt-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            {team.map((m) => <option key={m.id} value={m.id}>{m.id === me ? `${m.name} (me)` : m.name}</option>)}
          </Select>
          {task && owner !== boardUserId ? <p className="mt-1 flex items-center gap-1 text-xs text-muted"><ArrowRightLeft className="size-3" /> {linked ? "The project task is reassigned to them when you save." : "It moves to their board when you save."}</p> : null}
        </div>
        <div className="flex items-center justify-between pt-1">
          {!task ? (
            <span />
          ) : (
            <div className="flex flex-wrap gap-1">
              {linked && task.status !== "done" ? (
                <Button variant="ghost" size="sm" onClick={unassign} disabled={pending}><UserMinus /> {boardUserId === me ? "Unassign me" : "Unassign"}</Button>
              ) : (
                <Button variant="ghost" size="sm" className="text-danger" onClick={remove} disabled={pending}><Trash2 /> Delete</Button>
              )}
              {task.status === "done" ? <Button variant="ghost" size="sm" onClick={archive} disabled={pending}><Archive /> Archive</Button> : null}
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={save} disabled={pending || (!linked && !title.trim())}>{task ? "Save" : "Add task"}</Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** Done tasks no longer on the board (done more than the board's days ago, or archived), a page at a time. */
function PreviousDone({ agencyId, boardUserId, count, onReopened }: { agencyId: string; boardUserId: string; count: number; onReopened: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PreviousDoneItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [pending, start] = useTransition();
  const load = (offset: number) =>
    start(async () => {
      const r = await previousDoneAction(agencyId, boardUserId, offset);
      if (!r.ok) return void toast.error(r.error);
      setItems((prev) => (offset ? [...(prev ?? []), ...r.data.items] : r.data.items));
      setHasMore(r.data.hasMore);
    });
  const toggle = () => {
    if (!open && items === null) load(0);
    setOpen(!open);
  };
  const reopen = (item: PreviousDoneItem) =>
    start(async () => {
      const r = await moveTeamTaskAction(agencyId, item.id, "todo", -Math.floor(Date.now() / 1000));
      if (!r.ok) return void toast.error(r.error);
      setItems((prev) => (prev ?? []).filter((x) => x.id !== item.id));
      toast.success("Back in To do.");
      onReopened();
    });
  return (
    <section aria-label="Previous done" className="rounded-xl border border-line bg-surface">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold text-ink">
        <Archive className="size-4 text-muted" /> Previous done
        <span className="rounded-full bg-surface-muted px-1.5 text-xs font-medium text-muted ring-1 ring-line">{count}</span>
        <ChevronDown className={cn("ml-auto size-4 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="border-t border-line">
          {items === null ? (
            <p className="px-4 py-3 text-sm text-muted">Loading…</p>
          ) : items.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">Nothing here yet. Done tasks move here after a while, or when you archive them.</p>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((x) => {
                const href = projectHref(agencyId, x);
                return (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                    <span className="min-w-0 flex-1 text-muted line-through">{x.title}</span>
                    <span className="text-xs text-muted">
                      {[x.clientName, x.projectName].filter(Boolean).join(" · ")}
                      {href ? <Link href={href} className="ml-1 text-brand hover:underline">Open</Link> : null}
                    </span>
                    {x.completedAt ? <span className="text-xs text-muted">{DONE_ON.format(new Date(x.completedAt))}</span> : null}
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => reopen(x)} disabled={pending} title="Move it back to To do">
                      <RotateCcw className="size-3.5" /> Reopen
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {hasMore ? (
            <div className="border-t border-line px-4 py-2">
              <Button variant="ghost" size="sm" onClick={() => load(items?.length ?? 0)} disabled={pending}>Load more</Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
