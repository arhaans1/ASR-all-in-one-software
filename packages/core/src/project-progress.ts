/**
 * Project progress, due dates and the client-approval stage (ported from the ASR project
 * management app). Pure functions: they take a project's phases and tasks and work out where it
 * stands. Dates are counted on the India calendar so the team, the client and the server agree.
 */

export type DueAnchor = "onboarding" | "approval";
export type TaskOwner = "team" | "client";

export interface ProjectTaskLike {
  id: string;
  name: string;
  position: number;
  owner: TaskOwner | string;
  isOnboarding: boolean;
  isApproval: boolean;
  taskKey: string | null;
  done: boolean;
  completedAt: string | Date | null;
  /** Timing and order (docs/ONBOARDING-REVAMP.md "Task timing and order"). */
  startDays?: number | null;
  durationDays?: number | null;
  dependsOn?: string | null;
}

/** The task this one waits for while that isn't done yet (it can't be ticked until then), or null. */
export function waitingFor<T extends ProjectTaskLike>(task: T, all: readonly T[]): T | null {
  if (!task.dependsOn || task.done) return null;
  const before = all.find((t) => t.id === task.dependsOn);
  return before && !before.done ? before : null;
}

export interface PhaseLike<T extends ProjectTaskLike = ProjectTaskLike> {
  id: string;
  name: string;
  position: number;
  dueAfter: DueAnchor | string | null;
  dueDays: number | null;
  tasks: T[];
}

/** "awaiting" = our work is with the client for approval. */
export type PhaseStatus = "done" | "active" | "awaiting" | "upcoming";

export interface PhaseSummary<T extends ProjectTaskLike = ProjectTaskLike> {
  id: string;
  name: string;
  total: number;
  done: number;
  status: PhaseStatus;
  /** When the last task of a finished phase was ticked. */
  completedAt: string | null;
  /** Known once the point it counts from has been reached. */
  dueDate: string | null;
  /** Shown until then, e.g. "3 business days after onboarding is complete". */
  dueHint: string | null;
  /** "submit": the date our work goes to the client for approval; "due": the phase is finished. */
  dueKind: "due" | "submit";
  overdue: boolean;
  dueAfter: DueAnchor | null;
  dueDays: number | null;
  tasks: T[];
}

export type StageKey = "empty" | "onboarding" | "pending_approval" | "in_progress" | "complete";

export interface ProjectSummary<T extends ProjectTaskLike = ProjectTaskLike> {
  total: number;
  done: number;
  percent: number;
  onboardingTasks: T[];
  onboardingDone: number;
  hasOnboarding: boolean;
  onboardingComplete: boolean;
  onboardingCompletedAt: string | null;
  approvalCompletedAt: string | null;
  /** Waiting on the client right now. */
  clientPending: T[];
  /** Waiting on the agency team. */
  teamPending: T[];
  phases: PhaseSummary<T>[];
  stage: { key: StageKey; label: string };
  /** At least one phase carries a due rule. */
  hasTimeline: boolean;
  recentlyCompleted: (T & { phaseName: string })[];
  /** The next date the team has to meet (earliest open due/submit date), and whether anything is overdue. */
  nextDue: { phase: string; date: string; kind: "due" | "submit" } | null;
  overdue: boolean;
}

export const isClientTask = (t: ProjectTaskLike) => t.owner === "client";
export const isOnboardingTask = (t: ProjectTaskLike) => isClientTask(t) && t.isOnboarding;
export const isApprovalTask = (t: ProjectTaskLike) => t.isApproval;

const iso = (d: string | Date | null | undefined) => (d == null ? null : typeof d === "string" ? new Date(d).toISOString() : d.toISOString());
const latest = (dates: (string | Date | null | undefined)[]) => (dates.map(iso).filter(Boolean) as string[]).sort().pop() ?? null;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Count forward in business days (Saturdays and Sundays skipped). Friday + 3 = the next Wednesday. Noon India time on the day. */
export function addBusinessDays(from: string | Date, days: number): string {
  const date = new Date(new Date(from).getTime() + IST_OFFSET_MS);
  date.setUTCHours(12, 0, 0, 0);
  let remaining = Math.max(0, Math.floor(days));
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) remaining--;
  }
  return new Date(date.getTime() - IST_OFFSET_MS).toISOString();
}

export const indiaDay = (d: string | Date) => new Date(new Date(d).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export function formatProjectDate(d?: string | Date | null): string {
  if (!d) return "";
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

const dueHintFor = (anchor: DueAnchor, days: number) => {
  const span = `${days} business day${days === 1 ? "" : "s"}`;
  return anchor === "onboarding" ? `${span} after onboarding is complete` : `${span} after client approval`;
};

export function summarizeProject<T extends ProjectTaskLike>(categories: PhaseLike<T>[], now: Date = new Date()): ProjectSummary<T> {
  const ordered = [...categories]
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ ...c, tasks: [...c.tasks].sort((a, b) => a.position - b.position) }));
  const all = ordered.flatMap((c) => c.tasks);
  const done = all.filter((t) => t.done).length;

  const onboardingTasks = all.filter(isOnboardingTask);
  const onboardingDone = onboardingTasks.filter((t) => t.done).length;
  const onboardingComplete = onboardingTasks.length > 0 && onboardingDone === onboardingTasks.length;
  const onboardingCompletedAt = onboardingComplete ? latest(onboardingTasks.map((t) => t.completedAt)) : null;

  const approvalTasks = all.filter(isApprovalTask);
  const approvalComplete = approvalTasks.length > 0 && approvalTasks.every((t) => t.done);
  const approvalCompletedAt = approvalComplete ? latest(approvalTasks.map((t) => t.completedAt)) : null;

  // An approval can only be given once all our work listed before it is delivered. The client's
  // own open items (e.g. onboarding) don't hold back an approval of work we have delivered.
  const readyApprovalIds = new Set<string>();
  let teamWorkBeforeDone = true;
  for (const category of ordered) {
    for (const task of category.tasks) {
      if (isApprovalTask(task) && !task.done && teamWorkBeforeDone) readyApprovalIds.add(task.id);
      if (!task.done && !isClientTask(task)) teamWorkBeforeDone = false;
    }
  }
  const isWaitingApproval = (t: T) => isApprovalTask(t) && !t.done;
  const isBlockedApproval = (t: T) => isWaitingApproval(t) && !readyApprovalIds.has(t.id);

  const today = indiaDay(now);
  let activeAssigned = false;
  let submitDays: number | null = null; // the onboarding window most recently seen
  const phases: PhaseSummary<T>[] = ordered
    .filter((c) => c.tasks.length > 0)
    .map((c) => {
      const phaseDone = c.tasks.filter((t) => t.done).length;
      const open = c.tasks.filter((t) => !t.done);
      let status: PhaseStatus = "upcoming";
      if (open.length === 0) {
        status = "done";
      } else if (open.some((t) => readyApprovalIds.has(t.id))) {
        status = "awaiting";
        activeAssigned = true;
      } else if (open.every(isWaitingApproval)) {
        // Only a sign-off is left here, and there is nothing to sign off yet
      } else if (phaseDone > 0 || !activeAssigned) {
        status = "active";
        activeAssigned = true;
      }

      const anchor: DueAnchor | null = c.dueAfter === "onboarding" || c.dueAfter === "approval" ? c.dueAfter : null;
      const days = typeof c.dueDays === "number" ? c.dueDays : null;
      const anchorDate = anchor === "onboarding" ? onboardingCompletedAt : anchor === "approval" ? approvalCompletedAt : null;
      if (anchor === "onboarding" && days !== null) submitDays = days;

      // A phase that still holds an open approval first works towards handing its work to the
      // client, which happens in the same window as the phase before it.
      const awaitingSignOff = anchor === "approval" && c.tasks.some(isWaitingApproval) && submitDays !== null;
      let dueDate = anchor && days !== null && anchorDate ? addBusinessDays(anchorDate, days) : null;
      let dueHint = anchor && days !== null && !dueDate ? dueHintFor(anchor, days) : null;
      let dueKind: PhaseSummary["dueKind"] = "due";
      if (awaitingSignOff) {
        dueKind = "submit";
        dueDate = onboardingCompletedAt ? addBusinessDays(onboardingCompletedAt, submitDays!) : null;
        dueHint = dueDate ? null : dueHintFor("onboarding", submitDays!);
      }

      return {
        id: c.id,
        name: c.name,
        total: c.tasks.length,
        done: phaseDone,
        status,
        completedAt: status === "done" ? latest(c.tasks.map((t) => t.completedAt)) : null,
        dueDate,
        dueHint,
        dueKind,
        // Once it is with the client, a late approval is not ours to chase as overdue
        overdue: Boolean(dueDate && status !== "done" && status !== "awaiting" && indiaDay(dueDate) < today),
        dueAfter: anchor,
        dueDays: days,
        tasks: c.tasks,
      };
    });

  const notYetReached = new Set(phases.filter((p) => p.status === "upcoming").flatMap((p) => p.tasks.map((t) => t.id)));

  const recentlyCompleted = ordered
    .flatMap((c) => c.tasks.map((t) => ({ ...t, phaseName: c.name })))
    .filter((t) => t.done && t.completedAt)
    .sort((a, b) => (iso(a.completedAt)! < iso(b.completedAt)! ? 1 : -1))
    .slice(0, 6);

  const hasOnboarding = onboardingTasks.length > 0;
  const stage: ProjectSummary["stage"] =
    all.length === 0
      ? { key: "empty", label: "No tasks yet" }
      : done === all.length
        ? { key: "complete", label: "Complete" }
        : hasOnboarding && !onboardingComplete
          ? { key: "onboarding", label: "Onboarding" }
          : phases.some((p) => p.status === "awaiting")
            ? { key: "pending_approval", label: "Pending client approval" }
            : { key: "in_progress", label: "In progress" };

  const open = phases.filter((p) => p.status !== "done" && p.status !== "awaiting" && p.dueDate).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1));
  const nextDue = open[0] ? { phase: open[0].name, date: open[0].dueDate!, kind: open[0].dueKind } : null;

  return {
    total: all.length,
    done,
    percent: all.length === 0 ? 0 : Math.round((done / all.length) * 100),
    onboardingTasks,
    onboardingDone,
    hasOnboarding,
    onboardingComplete,
    onboardingCompletedAt,
    approvalCompletedAt,
    // The client can act now: an approval only once there is something to approve, other tasks
    // once the project has reached their phase.
    clientPending: all.filter((t) => !t.done && isClientTask(t) && !isBlockedApproval(t) && (isOnboardingTask(t) || !notYetReached.has(t.id))),
    teamPending: all.filter((t) => !t.done && !isClientTask(t)),
    phases,
    stage,
    hasTimeline: phases.some((p) => p.dueDate || p.dueHint),
    recentlyCompleted,
    nextDue,
    overdue: phases.some((p) => p.overdue),
  };
}
