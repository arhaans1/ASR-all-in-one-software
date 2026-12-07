import { profiles, workflowVersions, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getWorkflow, saveWorkflow } from "./automations";
import { UserFacingError } from "./errors";
import { TRIGGER_TYPES, allSteps, describeStep, exitGoalSchema, stepSchema, triggerSchema, type WorkflowStep } from "./workflow-schema";

/**
 * Version history of an automation (docs/AUTOMATIONS-MCP.md "Version history"). The database keeps the previous
 * name, trigger, steps and goals whenever a save changes them (newest 50); restoring one is a normal save, so the
 * version it replaces is kept too and a restore can itself be undone.
 */
export type WorkflowVersion = {
  id: string;
  name: string;
  /** When this version had been saved. */
  savedAt: Date;
  /** When a later save replaced it, and by whom (null: the system or a template push). */
  replacedAt: Date;
  replacedBy: string | null;
  trigger: string;
  stepCount: number;
  /** One line per step; steps inside an If / else are indented with "  ↳ ". */
  steps: string[];
};

function outline(steps: WorkflowStep[]): string[] {
  return steps.flatMap((s) =>
    s.type === "if_else"
      ? [describeStep(s), ...s.yes.map((y) => `  ↳ Yes: ${describeStep(y)}`), ...s.no.map((n) => `  ↳ No: ${describeStep(n)}`)]
      : [describeStep(s)],
  );
}

const parseSteps = (v: unknown) => z.array(stepSchema).catch([]).parse(v);

export async function listWorkflowVersions(tx: UserTx, subAccountId: string, workflowId: string, limit = 50): Promise<WorkflowVersion[]> {
  const rows = await tx
    .select({ v: workflowVersions, by: profiles.fullName, email: profiles.email })
    .from(workflowVersions)
    .leftJoin(profiles, eq(profiles.id, workflowVersions.replacedBy))
    .where(and(eq(workflowVersions.subAccountId, subAccountId), eq(workflowVersions.workflowId, workflowId)))
    .orderBy(desc(workflowVersions.createdAt), desc(workflowVersions.id))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map(({ v, by, email }) => {
    const trigger = triggerSchema.safeParse(v.trigger);
    const steps = parseSteps(v.steps);
    return {
      id: v.id,
      name: v.name,
      savedAt: v.savedAt,
      replacedAt: v.createdAt,
      replacedBy: by || email || null,
      trigger: trigger.success ? (TRIGGER_TYPES[trigger.data.type] ?? trigger.data.type) : "Unknown trigger",
      stepCount: allSteps(steps).length,
      steps: outline(steps),
    };
  });
}

/** Puts a saved version back (as a save: needs the right to edit automations; RLS). Returns the restored name. */
export async function restoreWorkflowVersion(tx: UserTx, subAccountId: string, workflowId: string, versionId: string): Promise<{ name: string; warning: string | null }> {
  if (!z.string().uuid().safeParse(versionId).success) throw new UserFacingError("Version not found.");
  const [v] = await tx
    .select()
    .from(workflowVersions)
    .where(and(eq(workflowVersions.subAccountId, subAccountId), eq(workflowVersions.workflowId, workflowId), eq(workflowVersions.id, versionId)));
  if (!v) throw new UserFacingError("Version not found.");
  const wf = await getWorkflow(tx, subAccountId, workflowId);
  if (!wf) throw new UserFacingError("Workflow not found.");
  // Row-level security would skip the update without an error for people who can't edit automations: say so instead.
  const [perm] = await tx.execute<{ ok: boolean }>(sql`select app.can_manage_sub_account(${subAccountId}::uuid) as ok`);
  if (!perm?.ok) throw new UserFacingError("Only people who can edit automations can restore a version.");
  const trigger = triggerSchema.safeParse(v.trigger);
  const steps = z.array(stepSchema).safeParse(v.steps);
  const exitOn = z.array(exitGoalSchema).safeParse(v.exitOn);
  if (!trigger.success || !steps.success || !exitOn.success) throw new UserFacingError("This version can't be restored: it uses settings that have changed since. Rebuild it by hand from the list of steps.");
  const { warning } = await saveWorkflow(tx, subAccountId, workflowId, { name: v.name, trigger: trigger.data, steps: steps.data, exitOn: exitOn.data });
  return { name: v.name, warning };
}
