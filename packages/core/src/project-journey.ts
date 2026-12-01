/**
 * The "road to launch": Onboarding → Welcome call → Stage 1, 2, 3… → the client's approval →
 * Ads go live. Built from the same phases as the task board, so it works for every template.
 * Each milestone has a date: the actual date once done, the due date when set, or an estimate.
 */
import { addBusinessDays, isApprovalTask, isOnboardingTask, type PhaseSummary, type ProjectSummary, type ProjectTaskLike } from "./project-progress";

export type MilestoneKind = "kickoff" | "call" | "stage" | "approval" | "launch";
export type MilestoneStatus = "done" | "current" | "upcoming";
export type DateKind = "done" | "due" | "estimate";

export interface Milestone {
  id: string;
  kind: MilestoneKind;
  /** "Start", "Kick-off", "Stage 1", "Your approval", "Launch" */
  tag: string;
  title: string;
  status: MilestoneStatus;
  date: string | null;
  dateKind: DateKind;
  overdue: boolean;
  /** The client's move (onboarding, approval, recordings). */
  waitingOnClient: boolean;
}

export interface Journey {
  milestones: Milestone[];
  /** null once everything is done */
  current: Milestone | null;
  launch: Milestone | null;
  stageCount: number;
}

/** Business days we assume the client takes to review. */
const REVIEW_DAYS = 2;
/** Business days we assume a phase with no due rule takes. */
const OPEN_PHASE_DAYS = 5;

const CALL_PATTERN = /\b(welcome|kick-?off|onboarding|strategy)\s+call\b/i;
const LAUNCH_PATTERN = /launch/i;

const toIso = (d: string | Date | null) => (d == null ? null : new Date(d).toISOString());
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

export function buildJourney<T extends ProjectTaskLike>(summary: ProjectSummary<T>, now: Date = new Date()): Journey | null {
  const phases = summary.phases;
  if (phases.length < 2) return null;

  const today = now.toISOString();
  const onboardingPhase = phases.find((p) => p.tasks.some(isOnboardingTask)) ?? null;
  const workPhases = phases.filter((p) => p !== onboardingPhase);
  if (workPhases.length === 0) return null;

  const callTask = workPhases.flatMap((p) => p.tasks).find((t) => t.owner !== "client" && CALL_PATTERN.test(t.name));
  const approvalTasks = phases.flatMap((p) => p.tasks).filter(isApprovalTask);
  const approvalPhase = phases.find((p) => p.tasks.some(isApprovalTask)) ?? null;
  const approvalOnlyPhase = approvalPhase && approvalPhase.tasks.every(isApprovalTask) ? approvalPhase : null;
  const lastPhase = workPhases[workPhases.length - 1]!;
  const launchPhase = LAUNCH_PATTERN.test(lastPhase.name) ? lastPhase : null;

  type Draft = Omit<Milestone, "status"> & { done: boolean };
  const drafts: Draft[] = [];
  let cursor: string | null = null; // the latest date so far, for estimates
  const push = (d: Draft) => {
    if (d.dateKind === "estimate" && d.date) d.date = later(later(d.date, today), cursor);
    drafts.push(d);
    if (d.date) cursor = later(cursor, d.date);
  };

  const onboardingAt = summary.onboardingCompletedAt;
  if (onboardingPhase) {
    push({
      id: `kickoff-${onboardingPhase.id}`,
      kind: "kickoff",
      tag: "Start",
      title: "Onboarding",
      done: summary.onboardingComplete,
      date: onboardingAt ?? today,
      dateKind: onboardingAt ? "done" : "estimate",
      overdue: false,
      waitingOnClient: !summary.onboardingComplete,
    });
  }
  const onboardingEstimate = onboardingAt ?? cursor ?? today;

  if (callTask) {
    push({
      id: `call-${callTask.id}`,
      kind: "call",
      tag: "Kick-off",
      title: "Welcome call",
      done: callTask.done,
      date: callTask.done ? toIso(callTask.completedAt) ?? onboardingEstimate : addBusinessDays(onboardingEstimate, 1),
      dateKind: callTask.done && callTask.completedAt ? "done" : "estimate",
      overdue: false,
      waitingOnClient: false,
    });
  }

  let approvalEstimate: string | null = summary.approvalCompletedAt;
  let stageNumber = 0;

  const phaseDate = (p: PhaseSummary<T>): { date: string | null; dateKind: DateKind } => {
    if (p.status === "done") return { date: p.completedAt, dateKind: "done" };
    if (p.dueDate && p.dueKind !== "submit") return { date: p.dueDate, dateKind: "due" };
    if (p.dueAfter === "onboarding" && p.dueDays !== null) return { date: addBusinessDays(onboardingEstimate, p.dueDays), dateKind: "estimate" };
    if (p.dueAfter === "approval" && p.dueDays !== null) {
      const anchor = approvalEstimate ?? addBusinessDays(cursor ?? today, REVIEW_DAYS);
      return { date: addBusinessDays(anchor, p.dueDays), dateKind: "estimate" };
    }
    return { date: addBusinessDays(cursor ?? today, OPEN_PHASE_DAYS), dateKind: "estimate" };
  };

  const pushApproval = () => {
    if (approvalTasks.length === 0) return;
    const done = approvalTasks.every((t) => t.done);
    const date = done ? summary.approvalCompletedAt : addBusinessDays(cursor ?? today, REVIEW_DAYS);
    approvalEstimate = done ? summary.approvalCompletedAt : date;
    push({
      id: `approval-${approvalTasks[0]!.id}`,
      kind: "approval",
      tag: "Your approval",
      title: approvalTasks[0]!.name.replace(/^review and /i, "").replace(/^./, (c) => c.toUpperCase()),
      done,
      date,
      dateKind: done ? "done" : "estimate",
      overdue: false,
      waitingOnClient: !done,
    });
  };

  for (const phase of workPhases) {
    if (phase === approvalOnlyPhase) {
      pushApproval();
      continue;
    }
    if (phase === approvalPhase) pushApproval();

    const isLaunch = phase === launchPhase;
    if (!isLaunch) stageNumber += 1;
    const { date, dateKind } = phaseDate(phase);
    push({
      id: `phase-${phase.id}`,
      kind: isLaunch ? "launch" : "stage",
      tag: isLaunch ? "Launch" : `Stage ${stageNumber}`,
      title: isLaunch ? "Ads go live" : phase.name,
      done: phase.status === "done",
      date,
      dateKind,
      overdue: phase.overdue,
      waitingOnClient: phase.tasks.some((t) => !t.done && t.owner === "client"),
    });
  }

  const firstOpen = drafts.findIndex((d) => !d.done);
  const milestones: Milestone[] = drafts.map(({ done, ...m }, i) => ({ ...m, status: done ? "done" : i === firstOpen ? "current" : "upcoming" }));

  return {
    milestones,
    current: firstOpen >= 0 ? milestones[firstOpen]! : null,
    launch: milestones.find((m) => m.kind === "launch") ?? null,
    stageCount: stageNumber,
  };
}
