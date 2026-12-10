import { profiles, workflowVersions, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getWorkflow, saveWorkflow } from "./automations";
import { UserFacingError } from "./errors";
import { TRIGGER_TYPES, allSteps, describeStep, elseIfTest, exitGoalSchema, stepSchema, triggerSchema, type WorkflowStep } from "./workflow-schema";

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
      ? [
          describeStep(s),
          ...s.yes.map((y) => `  ↳ Yes: ${describeStep(y)}`),
          ...(s.branches ?? []).flatMap((b) => [`  ↳ Else ${describeStep(elseIfTest(s, b)).replace(/^If /, "if ")}`, ...b.steps.map((y) => `    ↳ ${describeStep(y)}`)]),
          ...s.no.map((n) => `  ↳ No: ${describeStep(n)}`),
        ]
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

/**
 * Test run (docs/AUTOMATIONS-MCP.md "Test run"; GHL's "Test workflow"): runs the automation as saved for one contact
 * on the runner's next tick, even while it's a draft or paused, skipping the waits. The steps really happen (messages
 * are sent). Returns the run's id; its steps show in the automation's activity like any other run.
 */
export async function testWorkflow(tx: UserTx, workflowId: string, contactId: string): Promise<string> {
  if (!z.string().uuid().safeParse(contactId).success) throw new UserFacingError("Pick a contact to test with.");
  try {
    const [r] = await tx.execute<{ id: string }>(sql`select app.test_workflow(${workflowId}::uuid, ${contactId}::uuid) as id`);
    return r!.id;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "23505") throw new UserFacingError("That contact is already going through this automation. Cancel their run under Activity, or pick another contact.");
    if (cause?.code === "22023") throw new UserFacingError(cause.message === "add at least one step first" ? "Add at least one step and save before testing." : "Contact not found.");
    if (cause?.code === "42501") throw new UserFacingError("Only people who can edit automations (and see contacts) can run a test.");
    throw error;
  }
}
