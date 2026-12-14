"use client";

import { CalendarClock, Pencil, Plus, Repeat, Trash2, UserRound } from "lucide-react";
import { TASK_REPEATS, taskRepeatLabel, taskRepeatValue } from "@asr/core/task-repeat";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/form-dialog";
import { Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { addTaskAction, deleteTaskAction, setTaskDoneAction, updateTaskAction } from "@/app/s/[subAccountId]/contacts/tasks/actions";

export type TaskItem = {
  id: string;
  title: string;
  body: string;
  /** ISO time. */
  dueAt: string | null;
  status: "open" | "done";
  completedAt: string | null;
  contactId: string;
  contactName: string | null;
  assignedUserId: string | null;
  assigneeName: string | null;
  repeatEvery: number | null;
  repeatUnit: string | null;
};
type Person = { value: string; label: string };

/** "2026-12-05T15:30" in the account's time zone, for a datetime-local input. */
function localInput(iso: string | null, tz: string): string {
  if (!iso) return "";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function dueLabel(iso: string, tz: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: tz, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** The task form's fields (title, due, who, repeat, notes). `idPrefix` keeps ids apart when two task forms are on the page. */
export function TaskFields({ people, task, tz, defaultAssignee, idPrefix = "task" }: { people: Person[]; task?: TaskItem; tz: string; defaultAssignee?: string | null; idPrefix?: string }) {
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={`${idPrefix}-title`}>Task</Label>
        <Input id={`${idPrefix}-title`} name="title" required maxLength={200} defaultValue={task?.title ?? ""} placeholder="Call back about the quote" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idPrefix}-due`} hint={`optional · ${tz}`}>Due</Label>
          <Input id={`${idPrefix}-due`} name="dueAt" type="datetime-local" defaultValue={localInput(task?.dueAt ?? null, tz)} />
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-who`}>Assigned to</Label>
          <Select id={`${idPrefix}-who`} name="assignedUserId" defaultValue={task ? (task.assignedUserId ?? "") : (defaultAssignee ?? "")}>
            <option value="">Nobody</option>
            {people.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-repeat`} hint="needs a due date">Repeat</Label>
        <Select id={`${idPrefix}-repeat`} name="repeat" defaultValue={taskRepeatValue(task?.repeatEvery ?? null, task?.repeatUnit ?? null)} aria-describedby={`${idPrefix}-repeat-help`}>
          {TASK_REPEATS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          {/* A repeat set through the AI connector that isn't one of the usual choices. */}
          {task?.repeatEvery && task.repeatUnit && !TASK_REPEATS.some((r) => r.value === taskRepeatValue(task.repeatEvery, task.repeatUnit)) ? (
            <option value={taskRepeatValue(task.repeatEvery, task.repeatUnit)}>{taskRepeatLabel(task.repeatEvery, task.repeatUnit).replace("Repeats every", "Every")}</option>
          ) : null}
        </Select>
        <p id={`${idPrefix}-repeat-help`} className="mt-1 text-xs text-muted">When it's marked done, the next one is added, due that much later.</p>
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-body`} hint="optional">Notes</Label>
        <Textarea id={`${idPrefix}-body`} name="body" rows={3} maxLength={5000} defaultValue={task?.body ?? ""} />
      </div>
    </div>
  );
}

export function AddTaskButton({ subAccountId, contactId, people, tz, defaultAssignee, iconOnly }: { subAccountId: string; contactId: string; people: Person[]; tz: string; defaultAssignee?: string | null; /** A "+" (the contact page's Tasks card), named "Add task". */ iconOnly?: boolean }) {
  return (
    <FormDialog
      trigger={iconOnly ? <Plus className="size-4" aria-hidden /> : "Add task"}
      triggerLabel={iconOnly ? "Add task" : undefined}
      triggerVariant={iconOnly ? "ghost" : "secondary"}
      triggerSize={iconOnly ? "icon" : "md"}
      plusIcon={!iconOnly}
      title="New task" action={addTaskAction.bind(null, subAccountId, contactId)} submitLabel="Add task" successMessage="Task added.">
      <TaskFields people={people} tz={tz} defaultAssignee={defaultAssignee} />
    </FormDialog>
  );
}

/** Open tasks first (overdue in red), then done ones struck through. `showContact`: link each task to its contact. */
export function TaskList({ subAccountId, tasks, people, tz, showContact, empty }: { subAccountId: string; tasks: TaskItem[]; people: Person[]; tz: string; showContact?: boolean; empty: string }) {
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const now = Date.now();
  const act = (id: string, fn: () => Promise<{ error?: string } | undefined | null | { ok?: boolean }>, ok?: string) => {
    setBusy(id);
    start(async () => {
      const r = (await fn()) as { error?: string } | undefined;
      if (r?.error) toast.error(r.error);
      else if (ok) toast.success(ok);
      setBusy(null);
    });
  };
  if (!tasks.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {tasks.map((t) => {
        const done = t.status === "done";
        const overdue = !done && t.dueAt !== null && new Date(t.dueAt).getTime() < now;
        return (
          <li key={t.id} className={cn("flex items-start gap-3 py-3", busy === t.id && pending && "opacity-60")}>
            <input
              type="checkbox"
              className="mt-1 size-4 shrink-0"
              checked={done}
              aria-label={done ? `Reopen “${t.title}”` : `Mark “${t.title}” done`}
              disabled={busy === t.id && pending}
              onChange={(e) => act(t.id, () => setTaskDoneAction(subAccountId, t.id, e.target.checked))}
            />
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium text-ink", done && "text-muted line-through")}>{t.title}</p>
              {t.body ? <p className="mt-0.5 text-sm whitespace-pre-wrap text-muted">{t.body}</p> : null}
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                {t.dueAt ? (
                  <span className={cn("inline-flex items-center gap-1", overdue && "font-medium text-danger")}>
                    <CalendarClock className="size-3.5" /> {overdue ? "Overdue · " : ""}
                    {dueLabel(t.dueAt, tz)}
                  </span>
                ) : null}
                {t.repeatEvery && t.repeatUnit ? (
                  <span className="inline-flex items-center gap-1">
                    <Repeat className="size-3.5" aria-hidden /> {taskRepeatLabel(t.repeatEvery, t.repeatUnit)}
                  </span>
                ) : null}
                <span className="inline-flex items-center gap-1">
                  <UserRound className="size-3.5" /> {t.assigneeName ?? "Unassigned"}
                </span>
                {showContact ? (
                  t.contactName === null ? (
                    <span title="This contact isn't one of yours">Hidden contact</span>
                  ) : (
                    <Link href={`/s/${subAccountId}/contacts/${t.contactId}`} className="font-medium text-brand hover:underline">
                      {t.contactName}
                    </Link>
                  )
                ) : null}
                {done && t.completedAt ? <span>Done {dueLabel(t.completedAt, tz)}</span> : null}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <FormDialog
                trigger={<Pencil className="size-4" aria-label="Edit task" />}
                triggerVariant="ghost"
                plusIcon={false}
                title="Edit task"
                action={updateTaskAction.bind(null, subAccountId, t.id)}
                submitLabel="Save"
                successMessage="Task saved."
              >
                <TaskFields people={people} task={t} tz={tz} />
              </FormDialog>
              <button
                type="button"
                className="rounded p-1.5 text-muted hover:bg-surface-muted hover:text-danger"
                aria-label="Delete task"
                disabled={busy === t.id && pending}
                onClick={() => {
                  if (confirm(`Delete “${t.title}”?`)) act(t.id, () => deleteTaskAction(subAccountId, t.id), "Task deleted.");
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
