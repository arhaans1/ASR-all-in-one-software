import { workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { compileWorkflow, describeStep, stepSchema, type WorkflowStep } from "./workflow-schema";
import { byNaturalName } from "./automations";

/** One run of an automation for a contact, as the contact page's Automations card and the MCP show it. */
export type ContactAutomationRun = {
  id: string;
  workflowId: string;
  name: string;
  /** The automation's own status (active, paused, draft). */
  workflowStatus: string;
  /** The run's status: active, completed, failed or cancelled. */
  status: "active" | "completed" | "failed" | "cancelled";
  enrolledAt: Date;
  /** When an ended run ended (its last change); null while it runs. */
  endedAt: Date | null;
  /** An active run's next step and when it runs. */
  next: { label: string; at: Date } | null;
  /** Step N of M (the next step's place among the automation's steps), for an active run. */
  stepOf: { step: number; total: number } | null;
  error: string | null;
};

/** At most this many ended runs are listed (newest first); every active run is. */
export const ENDED_RUNS_SHOWN = 10;

/**
 * The step an active run does next: its program position, past any "goto" (the end of an If / else branch), as words.
 * Null when the run is past its last step (it finishes on its next turn).
 */
export function nextStepOf(steps: WorkflowStep[], position: number): { label: string; step: number; total: number } | null {
  const program = compileWorkflow(steps);
  let i = position;
  for (let hops = 0; hops < program.length && program[i]?.op === "goto"; hops++) i = (program[i] as { to: number }).to;
  const op = program[i];
  if (!op || op.op === "goto") return null;
  const label = op.op === "if" ? "If / else check" : describeStep(op.step);
  // The step's place among the steps a person sees (top level and inside branches, in order).
  const flat = flatSteps(steps);
  const at = flat.findIndex((s) => s.id === op.step.id);
  return { label, step: at < 0 ? i + 1 : at + 1, total: flat.length };
}

/**
 * When an active run goes on, as the automation's own activity shows it. The runner makes waits for a set moment (a date,
 * a time window, a drip batch) due 5 seconds early, so 9:00 is stored as 8:59:55. A plain Wait's activity shows its stored
 * time, so that one stays as it is.
 */
export function shownNextRun(steps: WorkflowStep[], position: number, due: Date): Date {
  const before = compileWorkflow(steps)[position - 1];
  const setMoment = before?.op === "run" && ["wait_event", "wait_window", "drip"].includes(before.step.type);
  // A message held for the automation's time window stays at its own step; windows open on the minute.
  return setMoment || due.getTime() % 60_000 === 55_000 ? new Date(due.getTime() + 5_000) : due;
}

function flatSteps(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.flatMap((s) => (s.type === "if_else" ? [s, ...flatSteps(s.yes), ...(s.branches ?? []).flatMap((b) => flatSteps(b.steps)), ...flatSteps(s.no)] : [s]));
}

/**
 * The automations a contact is in or was in (RLS: needs the Automations module), active runs first, then the newest
 * ended ones, plus the account's switched-on automations they aren't in now, for "Add to automation".
 */
export async function contactAutomations(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
): Promise<{ runs: ContactAutomationRun[]; choices: { id: string; name: string }[] }> {
  const rows = await tx
    .select({
      id: workflowEnrollments.id,
      workflowId: workflowEnrollments.workflowId,
      status: workflowEnrollments.status,
      currentStep: workflowEnrollments.currentStep,
      nextRunAt: workflowEnrollments.nextRunAt,
      enrolledAt: workflowEnrollments.enrolledAt,
      updatedAt: workflowEnrollments.updatedAt,
      lastError: workflowEnrollments.lastError,
      name: workflows.name,
      workflowStatus: workflows.status,
      steps: workflows.steps,
    })
    .from(workflowEnrollments)
    .innerJoin(workflows, eq(workflows.id, workflowEnrollments.workflowId))
    .where(and(eq(workflowEnrollments.subAccountId, subAccountId), eq(workflowEnrollments.contactId, contactId)))
    .orderBy(sql`(${workflowEnrollments.status} = 'active') desc`, desc(workflowEnrollments.updatedAt))
    .limit(200);
  const active = rows.filter((r) => r.status === "active");
  const ended = rows.filter((r) => r.status !== "active").slice(0, ENDED_RUNS_SHOWN);
  const runs = [...active, ...ended].map((r): ContactAutomationRun => {
    const live = r.status === "active";
    const steps = live ? z.array(stepSchema).catch([]).parse(r.steps) : [];
    const next = live ? nextStepOf(steps, r.currentStep) : null;
    return {
      id: r.id,
      workflowId: r.workflowId,
      name: r.name,
      workflowStatus: r.workflowStatus,
      status: r.status as ContactAutomationRun["status"],
      enrolledAt: r.enrolledAt,
      endedAt: live ? null : r.updatedAt,
      next: live ? { label: next?.label ?? "Finishing", at: shownNextRun(steps, r.currentStep, r.nextRunAt) } : null,
      stepOf: next ? { step: next.step, total: next.total } : null,
      error: r.lastError,
    };
  });
  const inNow = new Set(active.map((r) => r.workflowId));
  const on = await tx
    .select({ id: workflows.id, name: workflows.name })
    .from(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.status, "active")));
  return { runs, choices: on.filter((w) => !inNow.has(w.id)).sort(byNaturalName) };
}
