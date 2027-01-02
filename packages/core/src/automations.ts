import { AI_CHECK_LABELS } from "./form-schema";
import { clientOriginsForRun, textOnClientDomain } from "./client-origin";
import { deliverSocialMessage } from "./social-engage";
import { contacts, metaDatasets, poolMax, workflowEnrollments, workflowEvents, workflows, type UserTx } from "@asr/db";
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { textArray } from "./contacts";
import { parseCustomValues, type StoredCustomValue } from "./custom-fields";
import { objectRecordValues } from "./custom-objects";
import type { CustomFieldType } from "./field-types";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { sendPlatformEmail } from "./platform-email";
import { subAccountEmailBrands } from "./auth-email-sender";
import { fillDesign, isHtmlDesign, renderEmailText } from "./email-design";
import { cleanDesign, designBody } from "./email-html";
import { isPermissionDenied, UserFacingError } from "./errors";
import { accountMergeDetails, locationMergeFields, type AccountMergeDetails } from "./custom-values";
import { renderTemplate, type MergeContext } from "./merge-fields";
import { newInboundKey } from "./inbound-webhook";
import { planOf, queueLimit } from "./plans";
import { createAiClient, decryptSecret, modelOrDefault, type AiClient, type AiCredential } from "./ai";
import type { AiProvider } from "./ai-providers";
import { allSteps, compileWorkflow, emailSteps, describeStep, programPositions, exitGoalSchema, randomPercent, stepSchema, triggerRefs, triggerSchema, waitMs, withTriggerRefs, type ExitGoal, type WorkflowStep, type WorkflowTrigger, UPDATABLE_FIELDS, notifyRecipients, parseNotifyPhones, MANUAL_ACTION_LABELS, GOAL_WORDS, sendWindowSchema, WINDOWED_STEPS, windowDays, type SendWindow } from "./workflow-schema";
import { findStep, replaceStep } from "./workflow-check";
import { dayOfWaitEnds, fixedWaitDay } from "./wait-day";
import { sendCustomWebhook, sendWebhook, type Lookup } from "./webhook-out";
import { appOrigin, fillTriggerLinks, loadTriggerLinks } from "./trigger-links";
import type { TransportFactory } from "./messaging-providers";
import { nextTimeWindow } from "./availability";
import { formatBookingParts, formatBookingTime } from "./calendar-notifications";
import { funnelMergeFields, parseFunnelSettings } from "./funnel-settings";
import { findPlaceholders, listPlaceholders } from "./placeholders";
import { workflowWatchLink } from "./paid-vsl";
import { checkoutLinkOn, productLiveHost } from "./next-step";
import { cleanSchedule, upcomingSessions } from "./webinar-schedule";
import { roomToken, webinarJoinPath } from "./webinars";
import { runMetaEventStep } from "./meta-events";
import { DEFAULT_REVIEW_MESSAGE, DEFAULT_REVIEW_SUBJECT, newReviewToken, reviewLinkPath, reviewMessage } from "./reputation";
import { descNullsLast } from "./sql-order";
import { workflowRecipe } from "./workflow-recipes";
import { formatMoney } from "./payments";
import { documentLink } from "./documents";
import { recipientFields, sendTeamWhatsApps, type TeamWhatsAppOutcome, type TeamWhatsAppPerson } from "./team-whatsapp";
import { formatValue } from "./formatter";
import { pushAppointment } from "./calendar-sync";
import { withTimeout } from "./timeout";
import { inParallel, keyedLimit, limitTransactions, RUN_BUDGET_MS, statementByStatement, timedFetch, timedTransport, WORKFLOW_TIMEOUTS, workflowConcurrency, type Runner } from "./workflow-runner";

// ── Managing workflows (admins; RLS) ─────────────────────────────────────────────────────

export const workflowInput = z
  .object({ name: z.string().trim().min(1, "Name the workflow").max(120), trigger: triggerSchema, steps: z.array(stepSchema).max(50), exitOn: z.array(exitGoalSchema).max(10).default([]), allowReentry: z.boolean().optional(), sendWindow: sendWindowSchema.nullable().optional() })
  .superRefine((v, ctx) => {
    const ids = new Set<string>();
    allSteps(v.steps).forEach((s) => {
      if (ids.has(s.id)) ctx.addIssue({ code: "custom", message: "Two steps have the same id", path: ["steps"] });
      if (s.type === "go_to" && !v.steps.some((t) => t.id === s.stepId && t.id !== s.id)) ctx.addIssue({ code: "custom", message: "Choose the step for “Go to step” (a main step, not this one or one inside an If / else)", path: ["steps"] });
      if (s.type === "wait_until" && s.condition === "has_tag" && !s.tag) ctx.addIssue({ code: "custom", message: "Choose the tag for the “Wait until” step", path: ["steps"] });
      if (s.type === "stop_if" && s.condition.endsWith("tag") && !s.tag) ctx.addIssue({ code: "custom", message: "Choose the tag for the “Stop if” step", path: ["steps"] });
      if (s.type === "wait_event" && s.source === "custom_value" && !/^[a-z0-9_]{1,60}$/.test(s.ref)) ctx.addIssue({ code: "custom", message: "Choose the custom value that holds the event time", path: ["steps"] });
      if (s.type === "wait_event" && s.source === "date" && (s.when === "day_of" ? !fixedWaitDay(s.ref, s.timezone) : Number.isNaN(Date.parse(s.ref)) || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s.ref))) ctx.addIssue({ code: "custom", message: s.when === "day_of" ? "Choose the date to wait for" : "Enter the event date and time", path: ["steps"] });
      if (s.type === "update_opportunity" && s.owner === "user" && !UUID.test(s.userId)) ctx.addIssue({ code: "custom", message: "Choose the team member for the “Update deal” step", path: ["steps"] });
      if (s.type === "update_opportunity" && !s.title && !s.value && s.owner === "keep") ctx.addIssue({ code: "custom", message: "The “Update deal” step changes nothing: fill in a name, a value or an owner", path: ["steps"] });
      if (s.type === "ai_prompt" && s.saveTo !== "none" && !/^[a-z0-9_]{1,60}$/.test(s.target)) ctx.addIssue({ code: "custom", message: s.saveTo === "field" ? "Choose the contact field for the “Ask AI” answer" : "Choose the custom value for the “Ask AI” answer", path: ["steps"] });
      if (s.type === "notify_team") {
        const who = notifyRecipients(s);
        if (!who.length) ctx.addIssue({ code: "custom", message: "Choose who the “Notify team” step tells", path: ["steps"] });
        if (who.includes("emails") && !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(s.emails)) ctx.addIssue({ code: "custom", message: "Add the email addresses to notify", path: ["steps"] });
        if (who.includes("members") && !s.userIds.length) ctx.addIssue({ code: "custom", message: "Choose the team members to notify", path: ["steps"] });
        if (s.channel === "whatsapp" && who.length === 1 && who[0] === "emails") ctx.addIssue({ code: "custom", message: "WhatsApp needs team members or WhatsApp numbers, not typed email addresses", path: ["steps"] });
        if (s.channel === "email" && who.length === 1 && who[0] === "phones") ctx.addIssue({ code: "custom", message: "Typed WhatsApp numbers need “Send by” WhatsApp, or Email and WhatsApp", path: ["steps"] });
        if (s.channel !== "email") {
          if (who.includes("phones")) {
            const phones = parseNotifyPhones(s.phones);
            if (phones.invalid.length) ctx.addIssue({ code: "custom", message: `Check the WhatsApp numbers to notify (up to 10, with the country code, separated by commas): ${phones.invalid.slice(0, 3).join(", ")}`, path: ["steps"] });
            else if (!phones.valid.length) ctx.addIssue({ code: "custom", message: "Add the WhatsApp numbers to notify", path: ["steps"] });
          }
          if (s.whatsappBackup === s.whatsappVia) ctx.addIssue({ code: "custom", message: "The WhatsApp backup must be the other kind of WhatsApp, or none", path: ["steps"] });
          if (s.template && (s.whatsappVia === "api" || s.whatsappBackup === "api")) {
            if (!/^[a-z0-9_]{1,512}$/.test(s.template)) ctx.addIssue({ code: "custom", message: "Template names are lowercase with underscores, as approved in Meta", path: ["steps"] });
            if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(s.language)) ctx.addIssue({ code: "custom", message: "Template language: a code like en or en_US", path: ["steps"] });
          }
        }
      }
      if (s.type === "if_else") {
        const conditions = [s, ...(s.branches ?? [])];
        for (const c of conditions) {
          if ((c.condition === "has_tag" || c.condition === "missing_tag") && !c.tag) ctx.addIssue({ code: "custom", message: "Choose the tag for the “If / else” step", path: ["steps"] });
          if ((c.condition === "field_equals" || c.condition === "field_not_empty" || c.condition === "field_at_least" || c.condition === "field_contains") && !c.field) ctx.addIssue({ code: "custom", message: "Choose the field for the “If / else” step", path: ["steps"] });
          if (c.condition === "field_at_least" && !/^-?\d+(\.\d+)?$/.test(c.value)) ctx.addIssue({ code: "custom", message: "Enter a number for “is at least” in the “If / else” step", path: ["steps"] });
          if (c.condition === "field_contains" && !c.value) ctx.addIssue({ code: "custom", message: "Enter the text to look for in the “If / else” step", path: ["steps"] });
          if (c.condition === "dnd_on" && !["email", "whatsapp", "any"].includes(c.field)) ctx.addIssue({ code: "custom", message: "Choose email, WhatsApp or either for the “If / else” step", path: ["steps"] });
          if (c.condition === "in_stage" && !UUID.test(c.field)) ctx.addIssue({ code: "custom", message: "Choose the stage for the “If / else” step", path: ["steps"] });
          if (c.condition === "has_course" && !UUID.test(c.field)) ctx.addIssue({ code: "custom", message: "Choose the course for the “If / else” step", path: ["steps"] });
          if (c.condition === "has_community" && !UUID.test(c.field)) ctx.addIssue({ code: "custom", message: "Choose the community for the “If / else” step", path: ["steps"] });
          if (c.condition === "deal_status" && (!["open", "won", "lost", "abandoned"].includes(c.value) || (c.field !== "" && !UUID.test(c.field)))) ctx.addIssue({ code: "custom", message: "Choose the deal status for the “If / else” step", path: ["steps"] });
          if (c.condition === "random" && !(/^\d{1,2}$/.test(c.value) && Number(c.value) >= 1)) ctx.addIssue({ code: "custom", message: "Enter the percent (1-99) that goes down “Yes” in the “If / else” step", path: ["steps"] });
        }
        for (const b of s.branches ?? []) {
          if (ids.has(b.id) || b.id === s.id) ctx.addIssue({ code: "custom", message: "Two steps have the same id", path: ["steps"] });
          ids.add(b.id);
        }
      }
      ids.add(s.id);
    });
    // Goal event steps are main steps: the jump lands on a top-level step.
    if (v.steps.some((s) => s.type === "if_else" && [...s.yes, ...s.no, ...(s.branches ?? []).flatMap((b) => b.steps)].some((x) => x.type === "goal")))
      ctx.addIssue({ code: "custom", message: "Put the “Goal event” step in the main steps, not inside an If / else", path: ["steps"] });
    if (v.steps.some((s) => s.type === "goal" && s.goal === "tag_added" && !s.tag)) ctx.addIssue({ code: "custom", message: "Choose the tag for the “Goal event” step", path: ["steps"] });
    // Nothing runs after "Delete contact": it must end its list (the workflow, or its If / else branch).
    const lastOnly = (list: WorkflowStep[]) => list.some((s, i) => s.type === "delete_contact" && i < list.length - 1);
    if (lastOnly(v.steps) || v.steps.some((s) => s.type === "if_else" && (lastOnly(s.yes) || lastOnly(s.no) || (s.branches ?? []).some((b) => lastOnly(b.steps)))))
      ctx.addIssue({ code: "custom", message: "“Delete contact” must be the last step (of the workflow or of its If / else branch): nothing runs after it", path: ["steps"] });
      if (v.trigger.type === "date_reminder" && !v.trigger.field) ctx.addIssue({ code: "custom", message: "Choose the date field for the reminder", path: ["trigger"] });
      if ((v.trigger.type === "opportunity_stage_changed" || v.trigger.type === "opportunity_stale") && v.trigger.stageId && !v.trigger.pipelineId) ctx.addIssue({ code: "custom", message: "Choose the pipeline of the stage", path: ["trigger"] });
      if (v.trigger.type === "email_event" && v.trigger.source === "workflow" && !v.trigger.workflowId) ctx.addIssue({ code: "custom", message: "Choose the automation whose emails count", path: ["trigger"] });
      if (v.trigger.type === "email_event" && v.trigger.source === "template" && !v.trigger.templateId) ctx.addIssue({ code: "custom", message: "Choose the email template", path: ["trigger"] });
  if (allSteps(v.steps).length > 120) ctx.addIssue({ code: "custom", message: "That's too many steps for one workflow", path: ["steps"] });
  });

/** "W2 Reminders" before "W10 Follow-up": names compared with their numbers as numbers, case ignored. */
export const byNaturalName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });

/** The account's automations in natural name order (W1, W2 … W10), as the list, pickers and the MCP show them. */
export async function listWorkflows(tx: UserTx, subAccountId: string) {
  const rows = await tx
    .select({
      id: workflows.id,
      name: workflows.name,
      status: workflows.status,
      trigger: workflows.trigger,
      folder: workflows.folder,
      folderId: workflows.folderId,
      updatedAt: workflows.updatedAt,
      active: sql<number>`(select count(*)::int from ${workflowEnrollments} e where e.workflow_id = workflows.id and e.status = 'active')`,
      completed: sql<number>`(select count(*)::int from ${workflowEnrollments} e where e.workflow_id = workflows.id and e.status = 'completed')`,
    })
    .from(workflows)
    .where(eq(workflows.subAccountId, subAccountId))
    .orderBy(desc(workflows.updatedAt));
  return rows.sort(byNaturalName);
}

/** One automation's emails for pickers: its "Send email" steps in order (Email 1, Email 2, ...: an email sequence). */
export type WorkflowEmailChoice = { id: string; name: string; status: string; emails: { stepId: string; label: string }[] };

/** "Send email" steps of each automation in the account, in order, for "Email opened or link clicked" (RLS applies). */
export async function workflowEmailChoices(tx: UserTx, subAccountId: string): Promise<WorkflowEmailChoice[]> {
  const rows = await tx.select({ id: workflows.id, name: workflows.name, status: workflows.status, steps: workflows.steps }).from(workflows).where(eq(workflows.subAccountId, subAccountId)).orderBy(workflows.name);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    emails: emailSteps(Array.isArray(r.steps) ? r.steps : []),
  }));
}

export type WorkflowRecord = { id: string; name: string; status: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[]; allowReentry: boolean; sendWindow: SendWindow | null };

export async function getWorkflow(tx: UserTx, subAccountId: string, workflowId: string): Promise<WorkflowRecord | null> {
  const [row] = await tx.select().from(workflows).where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)));
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    trigger: triggerSchema.catch({ type: "contact_created" }).parse(row.trigger),
    steps: z.array(stepSchema).catch([]).parse(row.steps),
    exitOn: z.array(exitGoalSchema).catch([]).parse(row.exitOn),
    allowReentry: row.allowReentry,
    sendWindow: sendWindowSchema.nullable().catch(null).parse(row.sendWindow ?? null),
  };
}

/** A folder name for automations ("" or blank: no folder). */
export const workflowFolder = z
  .string()
  .trim()
  .max(40, "Keep the folder name to 40 characters")
  .nullish()
  .transform((v) => v || null);

/**
 * A new draft automation. folder: a folder name (the top-level folder of that name, made if missing) or { id } of one of
 * the account's folders (docs/AUTOMATIONS-MCP.md "Folders").
 */
export async function createWorkflow(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, name: string, folder?: string | null | { id: string | null }) {
  const placed =
    folder && typeof folder === "object"
      ? { folderId: folder.id ? z.string().uuid("Folder not found.").parse(folder.id) : null }
      : { folder: workflowFolder.parse(folder) };
  try {
    const [row] = await tx
      .insert(workflows)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: workflowInput.shape.name.parse(name), ...placed, trigger: { type: "form_submitted", formId: null }, steps: [], createdBy: scope.userId })
      .returning({ id: workflows.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create automations.");
    throw error;
  }
}

/** Fills a new workflow from a recipe (docs/AUTOMATIONS-MCP.md "Recipes"): its trigger, steps and exit goals; it stays a draft. */
export async function applyWorkflowRecipe(tx: UserTx, subAccountId: string, workflowId: string, key: string) {
  const recipe = workflowRecipe(key);
  if (!recipe) throw new UserFacingError("Choose one of the recipes");
  const [w] = await tx.select({ name: workflows.name }).from(workflows).where(and(eq(workflows.id, workflowId), eq(workflows.subAccountId, subAccountId)));
  if (!w) throw new UserFacingError("Workflow not found");
  await saveWorkflow(tx, subAccountId, workflowId, { name: w.name, trigger: recipe.trigger, steps: recipe.steps, exitOn: recipe.exitOn });
}

/**
 * "Send Meta event" steps need a dataset: the step's own (one of this account's), or the dataset of
 * the funnel the workflow belongs to. `strict` (turning on) also requires the funnel's dataset.
 */
async function metaStepProblem(tx: UserTx, subAccountId: string, workflowId: string, steps: WorkflowStep[], strict: boolean): Promise<string | null> {
  const meta = allSteps(steps).filter((s): s is Extract<WorkflowStep, { type: "meta_event" }> => s.type === "meta_event");
  if (!meta.length) return null;
  const datasets = await tx.select({ id: metaDatasets.id }).from(metaDatasets).where(eq(metaDatasets.subAccountId, subAccountId));
  const ids = new Set(datasets.map((d) => d.id));
  for (const s of meta) if (s.datasetId && !ids.has(s.datasetId)) return `The Meta dataset in “${describeStep(s)}” doesn't exist any more. Choose another.`;
  if (!strict || meta.every((s) => s.datasetId)) return null;
  const [f] = await tx.execute<{ ds: string | null }>(
    sql`select f.settings ->> 'metaDatasetId' as ds from public.funnels f where f.sub_account_id = ${subAccountId} and (f.assets -> 'workflowIds') ? ${workflowId} order by f.created_at limit 1`,
  );
  if (!f) return "Choose a Meta dataset in the “Send Meta event” step (this automation isn't part of a funnel).";
  if (!f.ds || !ids.has(f.ds)) return "The funnel this automation belongs to has no Meta dataset. Pick one on the funnel's Tracking tab, or choose one in the step.";
  return null;
}

/** Email steps with custom HTML cleaned (email-html.ts) and their text version refreshed, branches included. */
export function cleanStepDesigns(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.map((s): WorkflowStep => {
    if (s.type === "if_else")
      return { ...s, yes: cleanStepDesigns(s.yes) as typeof s.yes, branches: (s.branches ?? []).map((b) => ({ ...b, steps: cleanStepDesigns(b.steps) as typeof b.steps })), no: cleanStepDesigns(s.no) as typeof s.no };
    if (s.type === "send_email" && isHtmlDesign(s.design)) {
      const design = cleanDesign(s.design);
      return { ...s, design, body: designBody(design) };
    }
    return s;
  });
}

/**
 * Saves a workflow. `warning` is what would stop it being turned on (today: a "Send Meta event" step
 * with no dataset to send to), so the builder can say so at save time, not only at "Turn on".
 */
/** A "Delete contact" step is saved and turned on only by people who can delete contacts themselves. */
async function assertCanDeleteContacts(tx: UserTx, subAccountId: string, steps: WorkflowStep[]) {
  if (!allSteps(steps).some((s) => s.type === "delete_contact")) return;
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, 'contacts.delete') as ok`);
  if (!row?.ok) throw new UserFacingError("Only people who can delete contacts can add a “Delete contact” step.");
}

export async function saveWorkflow(tx: UserTx, subAccountId: string, workflowId: string, input: z.input<typeof workflowInput>): Promise<{ warning: string | null }> {
  const d = workflowInput.parse(input);
  await assertCanDeleteContacts(tx, subAccountId, d.steps);
  const problem = await metaStepProblem(tx, subAccountId, workflowId, d.steps, false);
  if (problem) throw new UserFacingError(problem);
  await tx
    .update(workflows)
    .set({
      name: d.name,
      trigger: withTriggerRefs(d.trigger, triggerRefs(d.trigger)),
      steps: cleanStepDesigns(d.steps),
      exitOn: d.exitOn,
      // "Allow re-entry" (left as it is when not sent, e.g. by older callers).
      ...(d.allowReentry === undefined ? {} : { allowReentry: d.allowReentry }),
      // "Time window" (null: any time; left as it is when not sent).
      ...(d.sendWindow === undefined ? {} : { sendWindow: d.sendWindow }),
      // "Inbound webhook": the workflow gets its own URL the first time the trigger is saved (kept if it changes back).
      ...(d.trigger.type === "inbound_webhook" ? { inboundKey: sql`coalesce(${workflows.inboundKey}, ${newInboundKey()})` } : {}),
    })
    .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)));
  return { warning: await metaStepProblem(tx, subAccountId, workflowId, d.steps, true) };
}

/**
 * Changes one step of a workflow (docs/AUTOMATIONS-MCP.md): `change` gets the step as it is and returns it changed; every
 * other step, the trigger, exit goals and settings are saved as they were. Read and saved in one go with the workflow
 * locked, so two changes to different steps at the same moment both stay. Null when there's no such workflow here.
 */
export async function updateWorkflowStep(
  tx: UserTx,
  subAccountId: string,
  workflowId: string,
  stepId: string,
  change: (step: WorkflowStep) => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<{ workflow: WorkflowRecord; step: WorkflowStep; warning: string | null } | null> {
  await tx.select({ id: workflows.id }).from(workflows).where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId))).for("update");
  const wf = await getWorkflow(tx, subAccountId, workflowId);
  if (!wf) return null;
  const found = findStep(wf.steps, stepId);
  const steps = replaceStep(wf.steps, stepId, found ? await change(found.step) : {});
  const { warning } = await saveWorkflow(tx, subAccountId, workflowId, { name: wf.name, trigger: wf.trigger, steps, exitOn: wf.exitOn });
  return { workflow: { ...wf, steps }, step: findStep(steps, stepId)!.step, warning };
}

/** Puts automations in the top-level folder of this name, made if missing (null: no folder). Returns how many moved (RLS: admins). */
export async function moveWorkflowsToFolder(tx: UserTx, subAccountId: string, workflowIds: string[], folder: string | null | undefined): Promise<number> {
  const ids = z.array(z.string().uuid()).min(1, "Pick at least one automation").max(200).parse(workflowIds);
  const name = workflowFolder.parse(folder);
  try {
    const rows = await tx
      .update(workflows)
      .set({ folder: name })
      .where(and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, ids)))
      .returning({ id: workflows.id });
    // Row-level security leaves rows the person can't change out of the update.
    if (!rows.length) throw new UserFacingError("Couldn't move it: only admins can change automations.");
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Couldn't move it: only admins can change automations.");
    throw error;
  }
}

/** The steps that still hold placeholder copy ("[EDIT]", "[Reminder subject]"…), with the placeholders found in each. */
export function stepsWithPlaceholders(steps: WorkflowStep[]): { step: WorkflowStep; marks: string[] }[] {
  return allSteps(steps).flatMap((step) => {
    const marks = findPlaceholders(step);
    return marks.length ? [{ step, marks }] : [];
  });
}

/**
 * Turns an automation on, off or back to draft. On is refused while a step is unfinished or still holds placeholder
 * copy (`allowPlaceholders`: only a funnel published with "Publish anyway", whose placeholder messages are then skipped).
 */
export async function setWorkflowStatus(tx: UserTx, subAccountId: string, workflowId: string, status: "active" | "paused" | "draft", opts: { allowPlaceholders?: boolean } = {}) {
  if (status === "active") {
    const wf = await getWorkflow(tx, subAccountId, workflowId);
    if (!wf) throw new UserFacingError("Workflow not found.");
    if (wf.steps.length === 0) throw new UserFacingError("Add at least one step before turning it on.");
    const bad = allSteps(wf.steps).find(
      (s) => !stepSchema.safeParse(s).success || (s.type === "send_whatsapp_template" && !s.template) || ((s.type === "add_tag" || s.type === "remove_tag") && !s.tag) || ((s.type === "webhook" || s.type === "custom_webhook") && !s.url),
    );
    if (bad) throw new UserFacingError(`Finish the step “${describeStep(bad)}” first.`);
    if (!opts.allowPlaceholders) {
      const left = stepsWithPlaceholders(wf.steps);
      if (left.length) {
        const [first] = left;
        const more = left.length > 1 ? ` (and ${left.length - 1} more ${left.length === 2 ? "step" : "steps"})` : "";
        throw new UserFacingError(`The step “${describeStep(first!.step)}”${more} still has placeholder text: ${listPlaceholders(first!.marks)}. Replace it with your own words before turning the automation on.`);
      }
    }
    await assertCanDeleteContacts(tx, subAccountId, wf.steps);
    const problem = await metaStepProblem(tx, subAccountId, workflowId, wf.steps, true);
    if (problem) throw new UserFacingError(problem);
  }
  await tx.update(workflows).set({ status }).where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)));
}

export type IdleFormAutomation = { id: string; name: string; status: string; formIds: string[] };

/**
 * Automations started by these forms (named in their "Form submitted" / "Form started" trigger) that aren't on: the
 * form still takes submissions, but nothing runs for them (no deal, no messages). Shown as a warning on the form,
 * the funnel and in the connector's add_form_to_funnel reply.
 */
export async function idleFormAutomations(tx: UserTx, subAccountId: string, formIds: string[]): Promise<IdleFormAutomation[]> {
  if (!formIds.length) return [];
  const rows = await tx
    .select({ id: workflows.id, name: workflows.name, status: workflows.status, trigger: workflows.trigger })
    .from(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), sql`${workflows.status} <> 'active'`, sql`${workflows.trigger}->>'type' in ('form_submitted', 'form_started', 'form_ai_approved', 'form_ai_rejected')`));
  const wanted = new Set(formIds);
  return rows.flatMap((r) => {
    const t = r.trigger as { formId?: unknown; formIds?: unknown };
    const named = [...(Array.isArray(t.formIds) ? t.formIds : []), t.formId].filter((x): x is string => typeof x === "string" && wanted.has(x));
    return named.length ? [{ id: r.id, name: r.name, status: r.status, formIds: [...new Set(named)] }] : [];
  });
}

/** One line for an idle automation: "“W1” is a draft" / "is paused". */
export const idleAutomationText = (a: { name: string; status: string }) => `“${a.name}” is ${a.status === "paused" ? "paused" : "a draft"}`;

export async function deleteWorkflow(tx: UserTx, subAccountId: string, workflowId: string) {
  await tx.delete(workflows).where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId)));
}

/** The most automations one bulk action (delete, turn off) or delete check takes. */
export const WORKFLOW_BULK_MAX = 200;
const wantedIds = (ids: readonly string[]) => {
  const out = [...new Set(ids.filter((id) => typeof id === "string" && UUID.test(id)))];
  if (out.length > WORKFLOW_BULK_MAX) throw new UserFacingError(`Pick at most ${WORKFLOW_BULK_MAX} automations at a time.`);
  return out;
};

/** How another automation points at one being deleted: starts it or ends it in a step, or starts on its emails. */
export type WorkflowReferenceKind = "start" | "end" | "trigger";
export type WorkflowDeleteImpact = {
  /** The automations found (unknown ids are left out), with how many contacts are in each right now. */
  workflows: { id: string; name: string; status: string; inProgress: number }[];
  /** Contacts in progress across them: their runs stop. */
  inProgress: number;
  /** Other automations (not being deleted) that point at them; those steps are skipped and the trigger never fires. */
  references: { id: string; name: string; status: string; targetId: string; targetName: string; kind: WorkflowReferenceKind }[];
};

/**
 * What deleting these automations would touch, for the confirmation (docs/AUTOMATIONS-MCP.md "Deleting automations"):
 * each one's status and contacts in progress, and the other automations whose "Start another automation" / "End
 * another automation" step or "Email opened or link clicked" trigger names them. RLS applies.
 */
export async function workflowDeleteImpact(tx: UserTx, subAccountId: string, ids: readonly string[]): Promise<WorkflowDeleteImpact> {
  const wanted = wantedIds(ids);
  if (!wanted.length) return { workflows: [], inProgress: 0, references: [] };
  const rows = await tx
    .select({
      id: workflows.id,
      name: workflows.name,
      status: workflows.status,
      inProgress: sql<number>`(select count(*)::int from ${workflowEnrollments} e where e.workflow_id = workflows.id and e.status = 'active')`,
    })
    .from(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, wanted)));
  const found = rows.sort(byNaturalName);
  const names = new Map(found.map((w) => [w.id, w.name]));
  const others = found.length
    ? await tx
        .select({ id: workflows.id, name: workflows.name, status: workflows.status, trigger: workflows.trigger, steps: workflows.steps })
        .from(workflows)
        .where(and(eq(workflows.subAccountId, subAccountId), notInArray(workflows.id, found.map((w) => w.id))))
    : [];
  const references: WorkflowDeleteImpact["references"] = [];
  for (const o of others.sort(byNaturalName)) {
    const seen = new Set<string>();
    const add = (targetId: string, kind: WorkflowReferenceKind) => {
      const name = names.get(targetId);
      if (name === undefined || seen.has(`${targetId}:${kind}`)) return;
      seen.add(`${targetId}:${kind}`);
      references.push({ id: o.id, name: o.name, status: o.status, targetId, targetName: name, kind });
    };
    const t = (o.trigger ?? {}) as { type?: string; source?: string; workflowId?: string | null };
    if (t.type === "email_event" && t.source === "workflow" && t.workflowId) add(t.workflowId, "trigger");
    for (const s of allSteps(Array.isArray(o.steps) ? (o.steps as WorkflowStep[]) : [])) {
      if (s.type === "start_workflow") add(s.workflowId, "start");
      else if (s.type === "end_workflow" && s.workflowId) add(s.workflowId, "end");
    }
  }
  return { workflows: found, inProgress: found.reduce((n, w) => n + w.inProgress, 0), references };
}

/**
 * Deletes automations for good (docs/AUTOMATIONS-MCP.md "Deleting automations"): their history, versions and
 * contacts' runs go with them, so running ones stop; messages already sent stay. As the person: row-level security
 * needs "Delete automations" (automations.delete), and the audit trigger logs each one. All or nothing: refused when
 * one they can see couldn't be deleted. Returns the ones deleted; ids that aren't in the account are left out.
 */
export async function deleteWorkflows(tx: UserTx, subAccountId: string, ids: readonly string[]): Promise<{ id: string; name: string }[]> {
  const wanted = wantedIds(ids);
  if (!wanted.length) return [];
  const found = await tx.select({ id: workflows.id }).from(workflows).where(and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, wanted)));
  if (!found.length) return [];
  const gone = await tx
    .delete(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, found.map((w) => w.id))))
    .returning({ id: workflows.id, name: workflows.name });
  if (gone.length < found.length) throw new UserFacingError("You don't have permission to delete automations in this account (Delete automations).");
  return gone.sort(byNaturalName);
}

/** Renames an automation (the list's row menu); RLS applies. */
export async function renameWorkflow(tx: UserTx, subAccountId: string, workflowId: string, name: string): Promise<string> {
  const clean = name.trim();
  if (!clean) throw new UserFacingError("Name the workflow.");
  if (clean.length > 120) throw new UserFacingError("Keep the name to 120 characters.");
  if (!(await getWorkflow(tx, subAccountId, workflowId))) throw new UserFacingError("Workflow not found.");
  const rows = await tx.update(workflows).set({ name: clean }).where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.id, workflowId))).returning({ id: workflows.id });
  if (!rows.length) throw new UserFacingError("You can't change automations in this account.");
  return clean;
}

/** "Turn off" on the list: pauses the ones that are on (drafts and paused ones stay). Returns how many were turned off. */
export async function pauseWorkflows(tx: UserTx, subAccountId: string, ids: readonly string[]): Promise<number> {
  const wanted = wantedIds(ids);
  if (!wanted.length) return 0;
  const on = and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, wanted), eq(workflows.status, "active"));
  const found = await tx.select({ id: workflows.id }).from(workflows).where(on);
  if (!found.length) return 0;
  const rows = await tx.update(workflows).set({ status: "paused" }).where(on).returning({ id: workflows.id });
  if (rows.length < found.length) throw new UserFacingError("You can't turn automations off in this account.");
  return rows.length;
}

/** How many contacts are on each step right now, and recent activity. */
export async function workflowProgress(tx: UserTx, workflowId: string) {
  const perStep = await tx
    .select({ step: workflowEnrollments.currentStep, count: sql<number>`count(*)::int` })
    .from(workflowEnrollments)
    .where(and(eq(workflowEnrollments.workflowId, workflowId), eq(workflowEnrollments.status, "active")))
    .groupBy(workflowEnrollments.currentStep);
  const totals = await tx
    .select({ status: workflowEnrollments.status, count: sql<number>`count(*)::int` })
    .from(workflowEnrollments)
    .where(eq(workflowEnrollments.workflowId, workflowId))
    .groupBy(workflowEnrollments.status);
  const recent = await tx
    .select({
      id: workflowEvents.id,
      kind: workflowEvents.kind,
      detail: workflowEvents.detail,
      stepIndex: workflowEvents.stepIndex,
      createdAt: workflowEvents.createdAt,
      contactId: workflowEvents.contactId,
      enrollmentId: workflowEvents.enrollmentId,
      contactName: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, ${contacts.phone}, 'Contact')`,
    })
    .from(workflowEvents)
    .leftJoin(contacts, eq(contacts.id, workflowEvents.contactId))
    .where(eq(workflowEvents.workflowId, workflowId))
    .orderBy(descNullsLast(workflowEvents.createdAt))
    .limit(50);
  return { perStep: Object.fromEntries(perStep.map((r) => [r.step, r.count])) as Record<number, number>, totals: Object.fromEntries(totals.map((r) => [r.status, r.count])) as Record<string, number>, recent };
}

/** One run of a workflow in this account (null when it isn't there or the person can't see it). */
export async function getEnrollment(tx: UserTx, subAccountId: string, enrollmentId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(enrollmentId)) return null;
  const [row] = await tx
    .select({ id: workflowEnrollments.id, workflowId: workflowEnrollments.workflowId, contactId: workflowEnrollments.contactId, status: workflowEnrollments.status })
    .from(workflowEnrollments)
    .where(and(eq(workflowEnrollments.subAccountId, subAccountId), eq(workflowEnrollments.id, enrollmentId)));
  return row ?? null;
}

export async function cancelEnrollment(tx: UserTx, enrollmentId: string) {
  try {
    await tx.execute(sql`select app.cancel_enrollment(${enrollmentId})`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can stop a contact's automation.");
    throw error;
  }
}

// ── Runner (app_service) ────────────────────────────────────────────────────────────────

type Claimed = {
  id: string;
  agency_id: string;
  sub_account_id: string;
  workflow_id: string;
  contact_id: string;
  current_step: number;
  steps: unknown;
  plan: string;
  contact: { first_name: string | null; last_name: string | null; email: string | null; phone: string | null; company_name: string | null; tags: string[]; custom_fields: Record<string, unknown>; unsubscribed?: boolean; dnd?: string[] };
  location_name: string;
  /** Business phone and address (app.account_merge_details), added before running. */
  location_phone?: string | null;
  location_address?: string | null;
  custom_values: Record<string, string>;
  /** A test run: its waits are skipped. */
  test: boolean;
};

export type RunDeps = { ai?: (credential: AiCredential) => AiClient; fetch?: typeof fetch; transport?: TransportFactory; now?: () => Date; lookup?: Lookup; notify?: typeof sendPlatformEmail; metaTimeoutMs?: number; random?: () => number; timeouts?: Partial<typeof WORKFLOW_TIMEOUTS> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why "Start another automation" didn't start one (app.workflow_start_other). */
const START_SKIPPED = {
  already: "they're already in it",
  not_started: "automations are paused for this account",
  inactive: "that automation isn't active",
  missing: "automation not found",
  self: "an automation can't start itself",
  loop: "automations started each other 5 times in a row",
} as const;

type FieldDefRow = { key: string; label: string; type: CustomFieldType; options: string[]; read_only: boolean };

/**
 * "Update contact field": turns the step's (rendered) text into the field's type the way a CSV import does,
 * then saves it. `shown`: the new value as merge fields show it (null when nothing changed).
 */
export async function runUpdateField(run: Runner, enrollmentId: string, field: string, raw: string): Promise<{ skipped: boolean; detail: string; shown: string | null }> {
  const text = raw.trim();
  let value: StoredCustomValue | null = text ? text.slice(0, 200) : null;
  if (!(field in UPDATABLE_FIELDS)) {
    const [row] = await run((tx) => tx.execute<{ d: FieldDefRow | null }>(sql`select app.workflow_field_def(${enrollmentId}, ${field}) as d`));
    const def = row?.d;
    if (!def) return { skipped: true, detail: "there's no contact field with that key", shown: null };
    if (def.read_only) return { skipped: true, detail: "that field is filled in by the app", shown: null };
    const parsed = parseCustomValues([{ id: "", object: "contact", key: def.key, label: def.label, type: def.type, options: def.options ?? [], groupId: null, folder: null, placeholder: null, position: 0, isSystem: false, readOnly: false }], { [def.key]: text });
    if (parsed.errors.length) return { skipped: true, detail: parsed.errors[0]!, shown: null };
    value = parsed.set[def.key] ?? null;
  }
  const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_update_field(${enrollmentId}, ${field}, ${value === null ? null : JSON.stringify(value)}::jsonb) as r`));
  if (row?.r === "none") return { skipped: true, detail: "couldn't change that field", shown: null };
  const shown = value === null ? "" : Array.isArray(value) ? value.join(", ") : String(value);
  return { skipped: false, detail: row?.r === "cleared" ? "cleared" : "done", shown };
}

const AI_STEP_SYSTEM = `You help a small business with its customer automations. Answer the request exactly as asked, in the language it's written in, as plain text: no preamble ("Sure", "Here is"), no quotes around the answer, no markdown unless asked. Keep it short unless the request says otherwise. If the request can't be answered from what it gives you, answer with an empty string.`;
const aiAnswerSchema = z.object({ answer: z.string() });

/**
 * "Ask AI": the prompt (merge fields already filled) answered with the account's own AI key, the request and tokens
 * counted as usage, and the answer kept on the run for {{ai.answer}}. Returns the answer, or why it was skipped.
 */
export async function runAiPrompt(run: Runner, enrollmentId: string, prompt: string, deps: RunDeps = {}): Promise<{ answer: string } | { skip: string }> {
  if (!prompt.trim()) return { skip: "the prompt was empty" };
  const [row] = await run((tx) =>
    tx.execute<{ c: { provider: AiProvider | null; model: string | null; encrypted_key: string | null; plan: string; ai_used: number | string } | null }>(sql`select app.workflow_ai_context(${enrollmentId}) as c`),
  );
  const c = row?.c;
  if (!c) return { skip: "the run is gone" };
  if (!c.provider || !c.encrypted_key) return { skip: "no AI key: add one under Settings → AI" };
  const plan = planOf(c.plan);
  if (plan.ai_requests !== null && Number(c.ai_used) + 1 > plan.ai_requests) return { skip: "this month's AI request limit has been reached" };
  const credential: AiCredential = { provider: c.provider, model: modelOrDefault(c.provider, c.model), apiKey: decryptSecret(c.encrypted_key) };
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  let out;
  try {
    out = await withTimeout(ai.generate({ system: AI_STEP_SYSTEM, prompt: prompt.slice(0, 8000), schema: aiAnswerSchema, name: "answer" }), deps.timeouts?.ai ?? WORKFLOW_TIMEOUTS.ai);
  } catch (error) {
    return { skip: `the AI couldn't answer: ${error instanceof UserFacingError ? error.message : "the AI service didn't answer"}` };
  }
  const answer = out.data.answer.trim().slice(0, 4000);
  await run((tx) => tx.execute(sql`select app.workflow_ai_finish(${enrollmentId}, ${answer}, ${out.inputTokens + out.outputTokens}, ${credential.provider}, ${credential.model})`));
  return answer ? { answer } : { skip: "the AI gave an empty answer" };
}

const toNumber = (v: string) => Number(v.replace(/[,\s₹$]/g, ""));

/**
 * "Math operation": the field's current value (as this run knows it; blank = 0) with the amount added, taken away,
 * multiplied or divided, saved like "Update contact field". Only number and money custom fields.
 */
export async function runNumberMath(
  run: Runner,
  enrollmentId: string,
  step: { field: string; op: "add" | "subtract" | "multiply" | "divide" },
  amountText: string,
  current: string | undefined,
): Promise<{ skipped: boolean; detail: string; shown: string | null }> {
  const skip = (detail: string) => ({ skipped: true, detail, shown: null });
  const [row] = await run((tx) => tx.execute<{ d: FieldDefRow | null }>(sql`select app.workflow_field_def(${enrollmentId}, ${step.field}) as d`));
  const def = row?.d;
  if (!def) return skip("there's no contact field with that key");
  if (def.type !== "number" && def.type !== "monetary") return skip("that isn't a number field");
  const amount = toNumber(amountText.trim());
  if (!amountText.trim() || !Number.isFinite(amount)) return skip(`the amount “${amountText.trim().slice(0, 40)}” isn't a number`);
  const before = current?.trim() ? toNumber(current) : 0;
  if (!Number.isFinite(before)) return skip("the field's value isn't a number");
  if (step.op === "divide" && amount === 0) return skip("can't divide by 0");
  const raw = step.op === "add" ? before + amount : step.op === "subtract" ? before - amount : step.op === "multiply" ? before * amount : before / amount;
  const result = Math.round(raw * 1e6) / 1e6; // no 0.30000000000000004
  if (!Number.isFinite(result) || Math.abs(result) > 1e15) return skip("the result is too big");
  const r = await runUpdateField(run, enrollmentId, step.field, String(result));
  return r.skipped ? r : { ...r, detail: `now ${r.shown}` };
}

function mergeContext(e: Claimed, timeZone?: string): MergeContext {
  const c = e.contact;
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || c.phone || "";
  return {
    contact: { id: e.contact_id, first_name: c.first_name ?? "", last_name: c.last_name ?? "", name, email: c.email ?? "", phone: c.phone ?? "", company_name: c.company_name ?? "", ...Object.fromEntries(Object.entries(c.custom_fields ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")])) },
    custom_values: e.custom_values ?? {},
    location: locationMergeFields(e.location_name, e.location_phone, e.location_address),
    timeZone,
  };
}

type AppointmentRow = { starts_at: string; timezone: string | null; calendar: string | null; location: string | null; meeting_url: string | null; host_name: string | null; cancel_reason?: string | null };

/** {{appointment.start_time}} ("Mon, 7 Dec 2026, 10:30 am (Asia/Kolkata)"), meeting_location (the online link, else the calendar's location), … */
export function appointmentMergeFields(a: AppointmentRow | null): Record<string, string> {
  if (!a) return {};
  return {
    start_time: formatBookingTime(a.starts_at, a.timezone || "Asia/Kolkata"),
    ...formatBookingParts(a.starts_at, a.timezone || "Asia/Kolkata"),
    meeting_location: a.meeting_url || a.location || "",
    meeting_link: a.meeting_url ?? "",
    calendar_name: a.calendar ?? "",
    host_name: a.host_name ?? "",
    cancel_reason: a.cancel_reason ?? "",
  };
}

type NotifyPerson = { user_id: string; email: string | null; name: string; reason: string; phone: string | null; time_zone: string | null };
type NotifyContext = {
  appointment: (AppointmentRow & { status: string; answers: { label: string; value: string }[] | null; host_time_zone?: string | null }) | null;
  form: { form: string; answers: { label: string; value: string }[] | null; ai_check?: string | null; ai_reasons?: { label: string | null; reason: string }[] | null } | null;
};

/** The first real time zone: the host's own (My profile), the calendar's, then the account's (India time last). */
export function notifyTimeZone(zones: (string | null | undefined)[]): string {
  for (const z of zones) {
    if (!z) continue;
    try {
      new Intl.DateTimeFormat("en", { timeZone: z });
      return z;
    } catch {
      /* not a real zone: try the next */
    }
  }
  return "Asia/Kolkata";
}

/** "Notify team" merge fields: {{appointment.*}} for the appointment the run is about, {{form.name}} / {{form.answers}} / {{form.ai_result}} / {{form.ai_reasons}}. */
export function notifyMergeFields(c: NotifyContext | null): { appointment: Record<string, string> | null; form: Record<string, string> } {
  const a = c?.appointment ?? null;
  const answers = [...(c?.form?.answers ?? []), ...(a?.answers ?? [])].filter((x) => x && `${x.value ?? ""}`.trim());
  return {
    appointment: a ? { ...appointmentMergeFields(a), status: a.status } : null,
    form: { name: c?.form?.form ?? "", answers: answers.map((x) => `${x.label}: ${Array.isArray(x.value) ? x.value.join(", ") : x.value}`).join("\n"), ...formAiFields(c?.form ?? null) },
  };
}

/** The form's AI answer check in words: {{form.ai_result}} ("AI rejected") and {{form.ai_reasons}} (one per line). */
const formAiFields = (f: NotifyContext["form"]) => ({
  ai_result: f?.ai_check ? (AI_CHECK_LABELS[f.ai_check] ?? f.ai_check) : "",
  ai_reasons: (f?.ai_reasons ?? []).map((r) => (r.label ? `${r.label}: ${r.reason}` : r.reason)).join("\n"),
});

/** "Include the lead's details": who they are, what they answered and the appointment, as plain lines. */
export function leadDetails(contact: Record<string, string>, c: NotifyContext | null): string {
  const lines = ["Lead details", `Name: ${contact.name || "(no name)"}`];
  if (contact.email) lines.push(`Email: ${contact.email}`);
  if (contact.phone) lines.push(`Phone: ${contact.phone}`);
  const f = notifyMergeFields(c);
  if (f.appointment) {
    const a = f.appointment;
    lines.push(`Appointment: ${a.calendar_name || "Appointment"}, ${a.start_time}${a.host_name ? ` with ${a.host_name}` : ""}${a.status && a.status !== "booked" ? ` (${a.status.replace("_", " ")})` : ""}`);
    if (a.meeting_link) lines.push(`Meeting link: ${a.meeting_link}`);
  }
  if (f.form.answers) lines.push("", f.form.name ? `Answers (${f.form.name}):` : "Answers:", f.form.answers);
  return lines.join("\n");
}

const MAX_STEPS_PER_RUN = 25;

/** The client account's time zone, or India time when it's missing or not a real zone. */
function zoneOrIndia(timeZone?: string): string {
  try {
    if (timeZone) new Intl.DateTimeFormat("en-IN", { timeZone });
    return timeZone || "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

/** Steps that only wait: a test run goes straight past them (docs/AUTOMATIONS-MCP.md "Test run"). */
const WAITING_STEPS = new Set(["wait", "drip", "wait_event", "wait_until", "wait_window", "manual_action"]);

/**
 * How many of a client account's runs may be sending through the same thing at once. A client's own mail server refuses
 * too many connections from one mailbox, and a number linked by QR code that sends in bursts gets banned: those keep
 * their pace however many runs go at once. Null: no limit of its own.
 */
async function sendingLimit(step: WorkflowStep, e: Claimed, batch: Batch): Promise<{ key: string; max: number } | null> {
  const channel = step.type === "send_email" ? "email" : step.type === "request_review" ? step.channel : step.type === "send_whatsapp" && step.channel === "qr" ? "whatsapp_qr" : null;
  if (channel === "whatsapp_qr" || (step.type === "notify_team" && step.channel !== "email" && (step.whatsappVia === "qr" || step.whatsappBackup === "qr"))) return { key: `qr:${e.sub_account_id}`, max: 1 };
  return channel === "email" && (await batch.ownMailbox(e.sub_account_id)) ? { key: `mail:${e.sub_account_id}`, max: 2 } : null;
}

/** One transaction at a time per key, over every server: for steps that count first and then write. */
const oneAtATime = (tx: UserTx, key: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

/** What the runs of one batch share. */
type Batch = {
  originsFor: ReturnType<typeof clientOriginsForRun>;
  /** Whether the account sends email through its own mail server (else Amazon SES). */
  ownMailbox: (subAccountId: string) => Promise<boolean>;
  sending: ReturnType<typeof keyedLimit>;
  /** No step starts after this time (Date.now()). */
  deadline: number;
};

/** Runs one claimed enrollment until it waits, finishes, fails or is out of time. A test run skips the waits. */
async function runEnrollment(run: Runner, e: Claimed, deps: RunDeps, batch: Batch, timeZone?: string): Promise<"waiting" | "completed" | "failed"> {
  const testRun = e.test;
  const began = Date.now();
  const timeouts = { ...WORKFLOW_TIMEOUTS, ...deps.timeouts };
  // A funnel workflow's "stop when they pay" goal is also reached by a payment for the funnel's product made before this
  // run started (a buyer who registers again gets no "payment not finished" reminders): the run ends here, before any step.
  if (!testRun) {
    const [paid] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_paid_goal(${e.id}) as ok`)).catch((error) => {
      console.error("paid goal check", error);
      return [];
    });
    if (paid?.ok) {
      await run((tx) => tx.execute(sql`select app.advance_enrollment(${e.id}, ${e.current_step}, 'completed', null::timestamptz, null, 'goal', 'Goal reached: already paid')`));
      return "completed";
    }
  }
  const steps = z.array(stepSchema).catch([]).parse(e.steps);
  const program = compileWorkflow(steps);
  const ctx = mergeContext(e, timeZone);
  if (deps.now) ctx.now = deps.now();
  // {{trigger_link.<slug>}}: this contact's own tracked link (loaded only when a step uses one).
  const links = JSON.stringify(e.steps).includes("trigger_link.") ? await run((tx) => loadTriggerLinks(tx, e.sub_account_id)).catch(() => new Map<string, string>()) : new Map<string, string>();
  // The contact's links open on the client's own working domain, else the app's address; links to the team's side of the
  // app ("Open the contact") always stay on the app's.
  const origins = await batch.originsFor(e.sub_account_id);
  const origin = origins.links;
  const onDomain = (t: string) => textOnClientDomain(t, origins, e.sub_account_id);
  // {{funnel.*}}: the settings of the funnel this workflow belongs to (and the contact's own room link).
  const loadFunnel = async () => {
    const [row] = await run((tx) => tx.execute<{ f: { name: string; settings: unknown; webinar_id: string | null; registration_id: string | null } | null }>(sql`select app.workflow_funnel(${e.id}) as f`));
    const f = row?.f;
    (ctx as Record<string, unknown>).funnel = f ? funnelMergeFields(
          f.name,
          parseFunnelSettings(f.settings),
          f.registration_id && origin ? `${origin}/w/room/${roomToken(f.registration_id)}` : null,
          f.webinar_id && origin ? `${origin}${webinarJoinPath(f.webinar_id, f.registration_id)}` : null,
        ) : {};
  };
  const usesFunnel = JSON.stringify(e.steps).includes("funnel.");
  if (usesFunnel) await loadFunnel().catch((error) => console.error("funnel merge fields", error));
  // {{funnel.watch_link}} (paid VSL): this contact's own signed link to the funnel's locked video.
  if (usesFunnel && JSON.stringify(e.steps).includes("funnel.watch_link")) {
    await workflowWatchLink(run, e.id, appOrigin())
      .then((link) => ((ctx as Record<string, unknown>).funnel = { ...((ctx as Record<string, unknown>).funnel as Record<string, string> | undefined), watch_link: link }))
      .catch((error) => console.error("watch link", error));
  }
  // {{appointment.*}}: the booking this run is about (the one that started it, or the one it waited for), else the contact's
  // next booked one (app.workflow_run_appointment; docs/AUTOMATIONS.md "Appointments").
  const usesAppointment = JSON.stringify(e.steps).includes("appointment.");
  const loadAppointment = async () => {
    if (!usesAppointment) return;
    await run((tx) => tx.execute<{ a: AppointmentRow | null }>(sql`select app.workflow_appointment(${e.id}) as a`))
      .then(([row]) => ((ctx as Record<string, unknown>).appointment = appointmentMergeFields(row?.a ?? null)))
      .catch((error) => console.error("appointment merge fields", error));
  };
  await loadAppointment();
  // {{contact.lead_score}}: loaded only when a step uses it (kept up to date by "Change lead score" steps below).
  const usesScore = JSON.stringify(e.steps).includes("contact.lead_score");
  if (usesScore) {
    const [row] = await run((tx) => tx.execute<{ s: number | null }>(sql`select app.workflow_lead_score(${e.id}) as s`)).catch(() => []);
    ctx.contact = { ...ctx.contact, lead_score: String(row?.s ?? 0) };
  }
  // {{form.*}}: the form this run is about (else the lead's latest), its answers and what the AI answer check said.
  if (/\{\{\s*form\./.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ c: NotifyContext | null }>(sql`select app.workflow_notify_context(${e.id}) as c`))
      .then(([row]) => ((ctx as Record<string, unknown>).form = notifyMergeFields(row?.c?.form ? { appointment: null, form: row.c.form } : null).form))
      .catch((error) => console.error("form merge fields", error));
  }
  // {{webhook.*}}: the fields of the inbound webhook request that started this run.
  if (JSON.stringify(e.steps).includes("webhook.")) {
    await run((tx) => tx.execute<{ w: Record<string, string> | null }>(sql`select app.workflow_webhook(${e.id}) as w`))
      .then(([row]) => ((ctx as Record<string, unknown>).webhook = row?.w ?? {}))
      .catch((error) => console.error("webhook merge fields", error));
  }
  // {{order.*}}: the order this run started from (a "Checkout abandoned" run), with a link back to its checkout.
  if (/\{\{\s*order\./.test(JSON.stringify(e.steps))) {
    await run(async (tx) => {
      const rows = await tx.execute<{ o: { product_id: string | null; product_name: string; amount: number; currency: string; coupon_code: string | null } | null }>(sql`select app.workflow_order(${e.id}) as o`);
      const id = rows[0]?.o?.product_id;
      // The checkout on the live domain of the funnel that sells the product (docs/FUNNELS.md "Checkout on your domain").
      return [rows, id ? checkoutLinkOn(await productLiveHost(tx, e.sub_account_id, id), id, origin) : ""] as const;
    })
      .then(([[row], checkoutLink]) => {
        const o = row?.o;
        let amount = "";
        try {
          amount = o ? formatMoney(o.amount, o.currency) : "";
        } catch {
          amount = o ? `${o.currency} ${(o.amount / 100).toFixed(2)}` : "";
        }
        (ctx as Record<string, unknown>).order = o
          ? { product_name: o.product_name, amount, currency: o.currency, coupon_code: o.coupon_code ?? "", checkout_link: checkoutLink }
          : {};
      })
      .catch((error) => console.error("order merge fields", error));
  }
  // {{invoice.*}}: the invoice this run started from (an "Invoice overdue" run), with the client's link to pay it.
  if (/\{\{\s*invoice\./.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ d: { id: string; number: string; title: string | null; total: number; paid_amount: number; currency: string; due_date: string | null } | null }>(sql`select app.workflow_invoice(${e.id}) as d`))
      .then(([row]) => {
        const d = row?.d;
        const money = (n: number) => {
          try {
            return formatMoney(n, d!.currency);
          } catch {
            return `${d!.currency} ${(n / 100).toFixed(2)}`;
          }
        };
        const due = d?.due_date ? new Date(`${d.due_date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
        let link = "";
        try {
          link = d && origin ? documentLink(origin, d.id) : "";
        } catch {
          link = "";
        }
        (ctx as Record<string, unknown>).invoice = d
          ? { number: d.number, title: d.title ?? "", total: money(d.total), amount_due: money(Math.max(0, d.total - d.paid_amount)), due_date: due, link }
          : {};
      })
      .catch((error) => console.error("invoice merge fields", error));
  }
  // {{ai.answer}}: the last "Ask AI" answer of this run (kept on the enrollment across waits).
  if (/\{\{\s*ai\./.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ c: { answer?: string } | null }>(sql`select app.workflow_ai_context(${e.id}) as c`))
      .then(([row]) => ((ctx as Record<string, unknown>).ai = { answer: row?.c?.answer ?? "" }))
      .catch((error) => console.error("ai merge fields", error));
  }
  // {{formatter.result}}: the last Formatter result of this run (kept on the enrollment across waits).
  if (/\{\{\s*formatter\./.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ v: string | null }>(sql`select app.workflow_formatter(${e.id}, null) as v`))
      .then(([row]) => ((ctx as Record<string, unknown>).formatter = { result: row?.v ?? "" }))
      .catch((error) => console.error("formatter merge fields", error));
  }
  // {{task.*}}: the task a "Task due" run was started for (due time in the account's time zone).
  if (/\{\{\s*task\./i.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ t: { title: string; body: string; due_at: string | null; assignee: string } | null }>(sql`select app.workflow_task_context(${e.id}) as t`))
      .then(([row]) => {
        const t = row?.t;
        let due = "";
        if (t?.due_at) {
          try {
            due = new Date(t.due_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: timeZone || "Asia/Kolkata" });
          } catch {
            due = new Date(t.due_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
          }
        }
        (ctx as Record<string, unknown>).task = t ? { title: t.title, body: t.body, due, assignee: t.assignee } : {};
      })
      .catch((error) => console.error("task merge fields", error));
  }
  // {{quiz.*}}: the contact's latest lesson quiz (score, result, lesson, course).
  if (/\{\{\s*quiz\./i.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ q: { score: number; result: string; lesson: string; course: string } | null }>(sql`select app.workflow_quiz_context(${e.id}) as q`))
      .then(([row]) => {
        const q = row?.q;
        (ctx as Record<string, unknown>).quiz = q ? { score: String(q.score), result: q.result, lesson: q.lesson, course: q.course } : {};
      })
      .catch((error) => console.error("quiz merge fields", error));
  }
  // {{assignment.*}}: the assignment answer the run was started for, else the contact's latest (lesson, course, result,
  // feedback).
  if (/\{\{\s*assignment\./i.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ a: { lesson: string; course: string; result: string; feedback: string } | null }>(sql`select app.workflow_assignment_context(${e.id}) as a`))
      .then(([row]) => {
        const a = row?.a;
        (ctx as Record<string, unknown>).assignment = a ? { lesson: a.lesson, course: a.course, result: a.result, feedback: a.feedback } : {};
      })
      .catch((error) => console.error("assignment merge fields", error));
  }
  // {{record.*}}: the contact's most recently linked or changed custom object record (of the trigger's object):
  // {{record.name}}, {{record.object}} and {{record.<field key>}}.
  if (/\{\{\s*record\./i.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ r: { name: string; object: string; values: Record<string, unknown>; fields: { key: string; type: string }[] } | null }>(sql`select app.workflow_record_context(${e.id}) as r`))
      .then(([row]) => ((ctx as Record<string, unknown>).record = row?.r ? recordMergeFields(row.r) : {}))
      .catch((error) => console.error("record merge fields", error));
  }
  // {{webhook_response.*}}: the last "Custom webhook" response of this run (kept on the enrollment across waits).
  if (/\{\{\s*webhook_response\./i.test(JSON.stringify(e.steps))) {
    await run((tx) => tx.execute<{ v: Record<string, string> | null }>(sql`select app.workflow_webhook_response(${e.id}, null) as v`))
      .then(([row]) => ((ctx as Record<string, unknown>).webhook_response = row?.v ?? {}))
      .catch((error) => console.error("webhook response merge fields", error));
  }
  const render = (t: string) => onDomain(renderTemplate(fillTriggerLinks(t, links, e.contact_id, origin), ctx));
  const renderEscaped = (t: string, escape: (v: string) => string) => renderTemplate(fillTriggerLinks(t, links, e.contact_id, origin), ctx, escape);
  const advance = (step: number, status: "active" | "completed" | "failed", nextRun: Date | null, error: string | null, kind: string, detail: string) =>
    run((tx) => tx.execute(sql`select app.advance_enrollment(${e.id}, ${step}, ${status}, ${nextRun?.toISOString() ?? null}::timestamptz, ${error}, ${kind}, ${detail})`));
  let i = e.current_step;
  // Set when a "Wait until event time" found its time already passed with "skip the messages too":
  // message steps are skipped until the next wait.
  let skipMessages = false;
  let sendWindow: SendWindow | null | undefined;
  const now = () => deps.now?.() ?? new Date();
  // Goal event steps: the contact reached a goal (the database marked the run and made it due). Jump to the nearest
  // such step that's still ahead and go on after it; when they're past all of them, the run waits on as it was.
  if (steps.some((s) => s.type === "goal")) {
    const [row] = await run((tx) => tx.execute<{ g: { hit: string[] | null; resume: string | null } | null }>(sql`select app.workflow_goal_take(${e.id}) as g`)).catch((error) => {
      console.error("goal check", error);
      return [];
    });
    const hit = row?.g?.hit ?? [];
    if (hit.length) {
      const pos = programPositions(steps);
      const ahead = hit
        .filter((id) => steps.some((s) => s.id === id && s.type === "goal"))
        .map((id) => ({ id, at: pos.get(id) }))
        .filter((t): t is { id: string; at: number } => t.at !== undefined && t.at >= i)
        .sort((a, b) => a.at - b.at)[0];
      if (ahead) {
        const goal = steps.find((s) => s.id === ahead.id) as WorkflowStep & { type: "goal" };
        i = ahead.at + 1;
        await run((tx) => tx.execute(sql`select app.workflow_goal_jump(${e.id}, ${i}, ${`Goal reached: ${GOAL_WORDS[goal.goal]}${goal.goal === "tag_added" ? ` “${goal.tag}”` : ""}, jumped to step ${steps.findIndex((s) => s.id === ahead.id) + 1}`})`));
      } else {
        const resume = row?.g?.resume ? new Date(row.g.resume) : null;
        if (resume && resume.getTime() > now().getTime() + 30_000) {
          await advance(i, "active", resume, null, "step", "Reached a goal they're already past: no change");
          return "waiting";
        }
      }
    }
  }
  /** When a "Wait until event time" ends (null: no time found), and for an appointment, which one it's about. */
  const eventWait = async (step: WorkflowStep & { type: "wait_event" }) => {
    let event: Date | null = null;
    let booking: { id: string | null; cancelled: boolean } | null = null;
    if (step.source === "appointment") {
      const [row] = await run((tx) => tx.execute<{ w: { id: string | null; at: string | null; cancelled: boolean } | null }>(sql`select app.workflow_appointment_wait(${e.id}, ${step.ref}) as w`));
      event = row?.w?.at ? new Date(row.w.at) : null;
      booking = { id: row?.w?.id ?? null, cancelled: row?.w?.cancelled === true };
    } else {
      const [row] = await run((tx) => tx.execute<{ at: string | Date | null }>(sql`select app.workflow_event_time(${e.id}, ${step.source}, ${step.ref}) as at`));
      event = row?.at ? new Date(row.at) : null;
    }
    let at: Date | null = null;
    if (step.when === "day_of") {
      at = dayOfWaitEnds(step, event);
    } else if (event) {
      at = new Date(event.getTime() + waitMs(step) * (step.when === "before" ? -1 : 1));
    }
    return { event, at, booking };
  };
  /** Waits at step `next - 1` until `at`; for an appointment, a move or cancellation meanwhile wakes the run. */
  const waitForEvent = async (step: WorkflowStep & { type: "wait_event" }, next: number, at: Date, bookingId: string | null) => {
    if (bookingId) await run((tx) => tx.execute(sql`select app.workflow_appointment_mark(${e.id}, ${JSON.stringify({ id: bookingId, step: next, at: at.toISOString() })}::jsonb)`));
    await advance(next, "active", new Date(at.getTime() - 5_000), null, "waiting", `${describeStep(step)} (until ${at.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
  };
  // Back from waiting for an appointment's time: it may have moved (wait for the new time) or been cancelled (nothing
  // after this is wanted any more: the run ends).
  if (!testRun && steps.length && JSON.stringify(e.steps).includes("wait_event")) {
    const [row] = await run((tx) => tx.execute<{ m: { id: string; step: number; at: string } | null }>(sql`select app.workflow_appointment_mark(${e.id}, null) as m`)).catch((error) => {
      console.error("appointment wait check", error);
      return [];
    });
    const before = program[i - 1];
    if (row?.m && row.m.step === i && before?.op === "run" && before.step.type === "wait_event" && before.step.source === "appointment") {
      const step = before.step;
      const w = await eventWait(step);
      if (!w.event) {
        await advance(i, "completed", null, null, "completed", `${describeStep(step)}: the appointment was cancelled, so the run ended`);
        return "completed";
      }
      if (w.at && w.at.getTime() > now().getTime() + 30_000) {
        await waitForEvent(step, i, w.at, w.booking?.id ?? null);
        return "waiting";
      }
      // Moved so close that this moment has already passed.
      if (w.at?.toISOString() !== row.m.at) skipMessages = step.ifPassed === "skip_messages";
    }
  }
  let stepsDone = 0;
  for (let n = 0; n < MAX_STEPS_PER_RUN; n++) {
    const op = program[i];
    if (!op) {
      await advance(i, "completed", null, null, "completed", "Finished the workflow");
      return "completed";
    }
    if (op.op === "goto") {
      i = op.to; // end of a "yes" branch: skip the "no" steps
      continue;
    }
    if (op.op === "if") {
      const b = op.step;
      try {
        // A random split (A/B test) is decided here; everything else is checked in the database.
        const yes =
          b.condition === "random"
            ? (deps.random?.() ?? Math.random()) * 100 < randomPercent(b.value)
            : (await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_check(${e.id}, ${b.condition}, ${render(b.tag).trim()}, ${b.field}, ${render(b.value).trim()}) as ok`)))[0]?.ok === true;
        i = yes ? i + 1 : op.elseAt;
        await advance(i, "active", null, null, "step", `${describeStep(b)}: ${yes ? "yes" : "no"}`);
      } catch (error) {
        console.error("workflow branch failed", error);
        await advance(i, "failed", null, "Couldn't check the condition", "failed", `${describeStep(b)}: couldn't check`);
        return "failed";
      }
      continue;
    }
    const step = op.step;
    const pace = skipMessages ? null : await sendingLimit(step, e, batch);
    const release = pace ? await batch.sending.acquire(pace.key, pace.max) : null;
    try {
      // Out of time (an AI answer needs more of it): the run goes on from this step in the next tick. A run that has had
      // its share goes on in the next batch, so one with many slow steps doesn't keep the others waiting. Never while
      // messages are being skipped: only this run knows that.
      const lastStart = batch.deadline - (step.type === "ai_prompt" ? Math.max(0, timeouts.ai - timeouts.send) : 0);
      const outOfTime = Date.now() > lastStart;
      if (!skipMessages && (outOfTime || (stepsDone > 0 && Date.now() - began > RUN_BUDGET_MS))) {
        await advance(i, "active", outOfTime ? new Date(batch.deadline + 1000) : null, null, "paused", "Continuing on the next run");
        return "waiting";
      }
      stepsDone += 1;
      // Fresh for each step: a service that didn't answer in this one is tried again by the next.
      const http = timedFetch(deps.fetch, timeouts.send);
      const sendDeps = { ...deps, fetch: http, transport: timedTransport(deps.transport, timeouts.send) };
      let kind = "step";
      let detail = describeStep(step);
      // The workflow's "Time window": a message reached outside it waits until it opens (a test run sends straight away).
      if (!testRun && !skipMessages && WINDOWED_STEPS.has(step.type)) {
        if (sendWindow === undefined) {
          const [row] = await run((tx) => tx.execute<{ w: unknown }>(sql`select app.workflow_send_window(${e.id}) as w`));
          sendWindow = sendWindowSchema.nullable().catch(null).parse(row?.w ?? null);
        }
        const opens = sendWindow ? nextTimeWindow(now(), zoneOrIndia(timeZone), sendWindow.days, sendWindow.from, sendWindow.to) : null;
        // Opening within the minute: send now (the runner ticks once a minute).
        if (sendWindow && opens && opens.getTime() - now().getTime() > 60_000) {
          await advance(i, "active", new Date(opens.getTime() - 5_000), null, "waiting", `${describeStep(step)}: outside the time window (${windowDays(sendWindow.days)} ${sendWindow.from}–${sendWindow.to}), waits until ${opens.toISOString().slice(0, 16).replace("T", " ")} UTC`);
          return "waiting";
        }
      }
      if (testRun && WAITING_STEPS.has(step.type)) {
        skipMessages = false;
        kind = "skipped";
        detail = `${describeStep(step)}: skipped in a test run`;
      } else switch (step.type) {
        case "wait": {
          skipMessages = false;
          // The runner ticks once a minute, a few ms after :00. Being due 5 s early lets the wait end
          // on the tick at its minute instead of one tick later.
          const at = new Date((deps.now?.() ?? new Date()).getTime() + waitMs(step) - 5_000);
          await advance(i + 1, "active", at, null, "waiting", `${describeStep(step)} (until ${at.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
          return "waiting";
        }
        case "drip": {
          // Its batch's release time; the first ones in a batch go straight on, the rest wait (GHL's Drip mode).
          const seconds = Math.round(waitMs({ amount: step.every, unit: step.unit }) / 1000);
          const [row] = await run((tx) => tx.execute<{ at: string | Date | null }>(sql`select app.workflow_drip_slot(${e.id}, ${step.id}, ${step.batchSize}, ${seconds}) as at`));
          const at = row?.at ? new Date(row.at) : null;
          if (!at || at.getTime() <= now().getTime() + 30_000) {
            detail = `${describeStep(step)}: let through now`;
            break;
          }
          skipMessages = false;
          await advance(i + 1, "active", new Date(at.getTime() - 5_000), null, "waiting", `${describeStep(step)} (next batch at ${at.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
          return "waiting";
        }
        case "wait_event": {
          const { event, at, booking } = await eventWait(step);
          if (booking?.cancelled) {
            await advance(i, "completed", null, null, "completed", `${describeStep(step)}: the appointment was cancelled, so the run ended`);
            return "completed";
          }
          if (!at || at.getTime() <= now().getTime()) {
            skipMessages = step.ifPassed === "skip_messages";
            kind = "skipped";
            detail = `${describeStep(step)}: ${event || at ? "that time has passed" : "no event time found"}${skipMessages ? ", skipping messages until the next wait" : ""}`;
            // The wait may have settled which booking the next messages are about.
            if (booking?.id) await loadAppointment();
            break;
          }
          skipMessages = false;
          await waitForEvent(step, i + 1, at, booking?.id ?? null);
          return "waiting";
        }
        case "wait_until": {
          const [row] = await run((tx) => tx.execute<{ s: { since: string; done: boolean; first: boolean } | null }>(sql`select app.workflow_wait_state(${e.id}, ${i}, ${step.condition}, ${step.condition === "opened" || step.condition === "clicked" ? step.stepId : render(step.tag).trim()}) as s`));
          const state = row?.s;
          if (!state) throw new Error("wait state missing");
          const deadline = new Date(new Date(state.since).getTime() + waitMs(step));
          if (state.done) {
            detail = `${describeStep(step)}: ${step.condition === "has_tag" ? "they have it" : "they did"}`;
            break;
          }
          if (now() >= deadline) {
            detail = `${describeStep(step)}: time ran out`;
            break;
          }
          skipMessages = false;
          // The claim leased the run for 5 minutes, so it's checked again then. Only the first check is logged.
          if (state.first) {
            const next = new Date(Math.min(deadline.getTime(), now().getTime() + 5 * 60_000));
            await advance(i, "active", next, null, "waiting", `${describeStep(step)} (until ${deadline.toISOString().slice(0, 16).replace("T", " ")} UTC at the latest)`);
          }
          return "waiting";
        }
        case "wait_window": {
          // In the client account's time zone (the one {{right_now.*}} uses).
          const opens = nextTimeWindow(now(), zoneOrIndia(timeZone), step.days, step.from, step.to);
          if (!opens) {
            detail = `${describeStep(step)}: inside the window`;
            break;
          }
          skipMessages = false;
          await advance(i + 1, "active", new Date(opens.getTime() - 5_000), null, "waiting", `${describeStep(step)} (until ${opens.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
          return "waiting";
        }
        case "move_opportunity": {
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_move_opportunity(${e.id}, ${step.pipelineId}::uuid, ${step.stageId}::uuid, ${step.createIfMissing}, ${render(step.title)}, ${step.forwardOnly ?? true}, ${step.markWon ?? false}) as r`));
          detail = `${describeStep(step)}: ${row?.r === "created" ? "created the deal" : row?.r === "moved" ? "moved" : row?.r === "kept" ? "kept in its later stage" : "no deal to move"}`;
          break;
        }
        case "remove_opportunity": {
          const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.workflow_remove_opportunity(${e.id}, ${step.pipelineId || null}::uuid, ${step.all}, ${step.openOnly}) as n`));
          const n = Number(row?.n ?? 0);
          if (n === 0) kind = "skipped";
          detail = `${describeStep(step)}: ${n === 0 ? "no deal" : n === 1 ? "1 deal removed" : `${n} deals removed`}`;
          break;
        }
        case "set_opportunity_status": {
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_set_opportunity_status(${e.id}, ${step.pipelineId || null}::uuid, ${step.status}, ${render(step.lostReason)}) as r`));
          if (row?.r === "none") kind = "skipped";
          detail = `${describeStep(step)}: ${row?.r === "updated" ? "done" : row?.r === "unchanged" ? `it was already ${step.status}` : "no deal"}`;
          break;
        }
        case "update_opportunity": {
          const valueText = render(step.value).trim();
          const amount = valueText ? toNumber(valueText) : null;
          if (amount !== null && !Number.isFinite(amount)) {
            kind = "skipped";
            detail = `${describeStep(step)}: the value “${valueText.slice(0, 40)}” isn't a number`;
            break;
          }
          const userId = step.owner === "user" && UUID.test(step.userId) ? step.userId : null;
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_update_opportunity(${e.id}, ${step.pipelineId || null}::uuid, ${step.openOnly}, ${render(step.title)}, ${amount === null ? null : String(amount)}::numeric, ${step.valueMode === "add"}, ${step.owner}, ${userId}::uuid) as r`));
          const r = row?.r ?? "none";
          if (r !== "updated") kind = "skipped";
          detail = `${describeStep(step)}: ${r === "updated" ? "done" : r === "unchanged" ? "nothing to change" : r === "bad_user" ? "that person isn't on the team any more" : step.openOnly ? "no open deal" : "no deal"}`;
          break;
        }
        case "update_field": {
          const r = await runUpdateField(run, e.id, step.field, render(step.value));
          if (r.skipped) kind = "skipped";
          detail = `${describeStep(step)}: ${r.detail}`;
          if (r.shown !== null) {
            const contact = ctx.contact as Record<string, string | undefined>;
            contact[step.field] = r.shown;
            if (step.field === "first_name" || step.field === "last_name") contact.name = [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.email || contact.phone || "";
          }
          break;
        }
        case "number_math": {
          const r = await runNumberMath(run, e.id, step, render(step.amount), (ctx.contact as Record<string, string | undefined>)[step.field]);
          if (r.skipped) kind = "skipped";
          detail = `${describeStep(step)}: ${r.detail}`;
          if (r.shown !== null) (ctx.contact as Record<string, string | undefined>)[step.field] = r.shown;
          break;
        }
        case "update_appointment": {
          const calendars = step.calendarIds.filter((c) => UUID.test(c));
          const [row] = await run((tx) => tx.execute<{ id: string | null }>(sql`select app.workflow_set_appointment_status(${e.id}, ${textArray(calendars)}::text[], ${step.status}) as id`));
          if (!row?.id) {
            kind = "skipped";
            detail = `${describeStep(step)}: ${step.status === "cancelled" ? "no upcoming booked appointment" : "no booked appointment that has started (last 30 days)"}`;
            break;
          }
          // A cancel takes the event off the connected Google / Outlook calendar, as when the team cancels.
          if (step.status === "cancelled") await pushAppointment(statementByStatement(run), row.id!, http).catch((error) => console.error("appointment sync", error));
          detail = `${describeStep(step)}: done`;
          break;
        }
        case "formatter": {
          const r = formatValue(step.action, render(step.input), render(step.option), step.option2, timeZone || "Asia/Kolkata");
          if ("error" in r) {
            kind = "skipped";
            detail = `${describeStep(step)}: ${r.error}`;
            break;
          }
          await run((tx) => tx.execute(sql`select app.workflow_formatter(${e.id}, ${r.value})`));
          (ctx as Record<string, unknown>).formatter = { result: r.value.slice(0, 4000) };
          detail = `${describeStep(step)}: “${r.value.length > 80 ? `${r.value.slice(0, 80)}…` : r.value}”`;
          if (step.field) {
            const u = await runUpdateField(run, e.id, step.field, r.value);
            if (u.skipped) {
              kind = "skipped";
              detail = `${detail} (not saved: ${u.detail})`;
            } else if (u.shown !== null) {
              const contact = ctx.contact as Record<string, string | undefined>;
              contact[step.field] = u.shown;
              if (step.field === "first_name" || step.field === "last_name") contact.name = [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.email || contact.phone || "";
            }
          }
          break;
        }
        case "remove_owner": {
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_clear_owner(${e.id}) as r`));
          if (row?.r === "cleared") detail = "Remove owner: done";
          else {
            kind = "skipped";
            detail = "Remove owner: they have no owner";
          }
          break;
        }
        case "delete_contact": {
          // Ends the run here (it's the last step of its list); the contact's other runs are cancelled by the delete.
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_delete_contact(${e.id}, ${i + 1}) as r`));
          if (row?.r === "deleted") return "completed";
          kind = "skipped";
          detail = "Delete contact: the contact was already deleted";
          break;
        }
        case "set_conversation_ai": {
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_set_conversation_ai(${e.id}, ${step.on}) as r`));
          const r = row?.r ?? "none";
          if (r !== "done") kind = "skipped";
          detail = `${describeStep(step)}: ${r === "done" ? "done" : r === "unchanged" ? "it already was" : "they have no conversation yet"}`;
          break;
        }
        case "edit_conversation": {
          const [row] = await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_edit_conversation(${e.id}, ${step.action}) as r`));
          const r = row?.r ?? "none";
          if (r !== "done") kind = "skipped";
          detail = `${describeStep(step)}: ${r === "done" ? "done" : r === "unchanged" ? "it already was" : "they have no conversation yet"}`;
          break;
        }
        case "assign_owner": {
          // One at a time per account: it picks whoever has the fewest contacts, so two at once would pick the same person.
          const [row] = await run(async (tx) => (await oneAtATime(tx, `workflow-owner:${e.sub_account_id}`), tx.execute<{ r: string }>(sql`select app.workflow_assign_owner(${e.id}, ${textArray(step.userIds.filter((u) => UUID.test(u)))}::uuid[], ${step.keepExisting}) as r`)));
          const r = row?.r ?? "none";
          if (r === "none") kind = "skipped";
          detail = `${describeStep(step)}: ${r.startsWith("to:") ? `assigned to ${r.slice(3)}` : r === "kept" ? "they already have an owner" : "nobody on the team to assign"}`;
          break;
        }
        case "manual_action": {
          // Waits in Contacts → Manual actions until someone marks it done or skips it (that wakes the run at once).
          skipMessages = false;
          const userId = step.assignTo === "user" && UUID.test(step.userId) ? step.userId : null;
          const title = render(step.title).trim() || MANUAL_ACTION_LABELS[step.kind];
          const [row] = await run((tx) =>
            tx.execute<{ r: { status: "created" | "pending" | "done" | "skipped"; by?: string | null; note?: string } | null }>(
              sql`select app.workflow_manual_action(${e.id}, ${i}, ${step.kind}, ${title}, ${render(step.instructions).trim()}, ${userId}::uuid, ${step.assignTo === "owner"}, ${`${MANUAL_ACTION_LABELS[step.kind]}: ${title.slice(0, 60)} (waiting for the team)`}) as r`,
            ),
          );
          const r = row?.r;
          if (!r) return "waiting"; // the run was stopped meanwhile
          if (r.status === "created" || r.status === "pending") return "waiting";
          const by = r.by ? ` by ${r.by}` : "";
          const note = r.note ? `: “${r.note.slice(0, 200)}”` : "";
          detail = `${MANUAL_ACTION_LABELS[step.kind]} ${r.status === "done" ? "done" : "skipped"}${by}${note}`;
          if (r.status === "skipped") kind = "skipped";
          break;
        }
        case "create_task": {
          const dueAt = step.dueAmount > 0 ? new Date(now().getTime() + step.dueAmount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[step.dueUnit]) : null;
          const userId = step.assignTo === "user" && UUID.test(step.userId) ? step.userId : null;
          const [row] = await run((tx) => tx.execute<{ id: string | null }>(sql`select app.workflow_create_task(${e.id}, ${render(step.title).trim()}, ${render(step.body).trim()}, ${dueAt?.toISOString() ?? null}::timestamptz, ${userId}::uuid, ${step.assignTo === "owner"}) as id`));
          if (!row?.id) {
            kind = "skipped";
            detail = `${describeStep(step)}: the title was empty`;
          }
          break;
        }
        case "add_note": {
          const body = render(step.body).trim();
          const [row] = await run((tx) => tx.execute<{ id: string | null }>(sql`select app.workflow_add_note(${e.id}, ${body}) as id`));
          if (!row?.id) {
            kind = "skipped";
            detail = `${describeStep(step)}: the note was empty`;
          }
          break;
        }
        case "notify_team": {
          if (skipMessages) {
            kind = "skipped";
            detail = `${describeStep(step)}: skipped (event time passed)`;
            break;
          }
          const who = notifyRecipients(step);
          const typed = who.includes("emails") ? step.emails.split(/[\s,;]+/).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).slice(0, 10) : [];
          const people = who.some((w) => w !== "emails")
            ? await run((tx) => tx.execute<NotifyPerson>(sql`select * from app.workflow_notify_people(${e.id}, ${textArray(who)}, ${textArray(step.userIds.filter((u) => UUID.test(u)))}::uuid[])`))
            : [];
          // {{appointment.*}} here is the appointment this run is about (for appointment triggers, the one that fired
          // it, even when cancelled); {{form.*}} the lead's latest answers.
          const about = await run((tx) => tx.execute<{ c: NotifyContext | null }>(sql`select app.workflow_notify_context(${e.id}) as c`))
            .then(([row]) => row?.c ?? null)
            .catch((error) => (console.error("notify context", error), null));
          // Times in the host's own time zone, else the calendar's, else the account's.
          if (about?.appointment) about.appointment.timezone = notifyTimeZone([about.appointment.host_time_zone, about.appointment.timezone, timeZone]);
          const fields = notifyMergeFields(about);
          const local = { ...ctx, ...(fields.appointment ? { appointment: { ...((ctx as Record<string, unknown>).appointment as object | undefined), ...fields.appointment } } : {}), form: fields.form };
          const lead = step.includeLead ? leadDetails(ctx.contact as Record<string, string>, about) : "";
          const app = appOrigin();
          const contactLink = app ? `${app}/s/${e.sub_account_id}/contacts/${e.contact_id}` : "";
          const more = { lead: { details: leadDetails(ctx.contact as Record<string, string>, about), link: contactLink } };
          // Written for each person: {{recipient.first_name}} is theirs (empty for a typed address or number).
          const sayTo = (to: { name: string; email?: string | null; phone?: string | null } | null) => (t: string) =>
            renderTemplate(fillTriggerLinks(t, links, e.contact_id, origin), { ...local, ...more, recipient: recipientFields(to) });
          const textFor = (say: (t: string) => string) => `${say(step.body)}${lead ? `\n\n${lead}` : ""}${contactLink ? `\n\nOpen the contact: ${contactLink}` : ""}`;

          // One message per person: named people first, then typed addresses nobody already has.
          const wantEmail = step.channel !== "whatsapp";
          const emailTo = new Map<string, { to: string; person: NotifyPerson | null }>();
          const skipped: string[] = [];
          for (const p of people) {
            if (p.email) emailTo.set(p.email.toLowerCase(), { to: p.email, person: p });
            else if (wantEmail) skipped.push(`${p.name} (no email)`);
          }
          for (const t of typed) if (!emailTo.has(t.toLowerCase())) emailTo.set(t.toLowerCase(), { to: t, person: null });
          let sent = 0;
          if (wantEmail) {
            // In the client account's agency look (name, logo, colour); ASR Media Pro's if the lookup fails.
            const brand = emailTo.size
              ? await run((tx) => subAccountEmailBrands(tx, [e.sub_account_id]))
                  .then((m) => m.get(e.sub_account_id) ?? null)
                  .catch(() => null)
              : null;
            for (const { to, person } of emailTo.values()) {
              try {
                const say = sayTo(person);
                const mail = { to, subject: say(step.subject), text: textFor(say), brand };
                await (deps.notify ? deps.notify(mail) : sendPlatformEmail(mail, http));
                sent += 1;
              } catch (error) {
                console.error("notify team failed", error);
              }
            }
          }
          const notes: string[] = [];
          if (skipped.length) notes.push(`skipped ${skipped.join(", ")}`);
          const tried = wantEmail ? emailTo.size : 0;
          if (tried && sent && sent < tried) notes.push(`couldn't email ${tried - sent}`);
          // WhatsApp: straight to their phones, never through the contact's conversation. Nothing here stops the run.
          let wa: TeamWhatsAppOutcome | null = null;
          if (step.channel !== "email") {
            const team: TeamWhatsAppPerson[] = [
              ...people.map((p) => ({ userId: p.user_id, name: p.name, phone: p.phone, say: sayTo(p) })),
              ...(who.includes("phones") ? parseNotifyPhones(step.phones).valid.map((phone) => ({ userId: null, name: phone, phone, say: sayTo({ name: "", phone }) })) : []),
            ];
            wa = await sendTeamWhatsApps(run, { enrollmentId: e.id, subAccountId: e.sub_account_id, stepIndex: i, timeZone, settings: step, people: team, text: textFor }, { fetch: http, now: deps.now }).catch((error) => {
              console.error("notify team WhatsApp failed", error);
              return { sent: 0, failed: 1, notes: ["WhatsApp couldn't be sent: something went wrong on our side"] };
            });
            notes.push(...wa.notes);
            if (!wantEmail && typed.length) notes.push("typed email addresses got nothing: this step sends by WhatsApp only");
          }
          const done = [sent ? `emailed ${sent}` : "", wa?.sent ? `WhatsApp sent to ${wa.sent}` : ""].filter(Boolean).join(", ");
          if (!done || wa?.failed) kind = "send_failed";
          detail = `${describeStep(step)}: ${done || (tried || wa?.failed ? "couldn't send" : "nobody to notify")}${notes.length ? `; ${notes.join("; ")}` : ""}`;
          break;
        }
        case "add_tag":
        case "remove_tag": {
          const tag = render(step.tag).trim();
          await run((tx) => tx.execute(sql`select app.workflow_set_tags(${e.id}, ${textArray(step.type === "add_tag" ? [tag] : [])}, ${textArray(step.type === "remove_tag" ? [tag] : [])})`));
          break;
        }
        case "adjust_score": {
          const [row] = await run((tx) => tx.execute<{ score: number | null }>(sql`select app.workflow_adjust_score(${e.id}, ${step.mode}, ${step.amount}) as score`));
          detail = `${describeStep(step)}: now ${row?.score ?? "?"}`;
          if (usesScore && row?.score != null) ctx.contact = { ...ctx.contact, lead_score: String(row.score) };
          break;
        }
        case "create_opportunity": {
          await run((tx) => tx.execute(sql`select app.workflow_create_opportunity(${e.id}, ${step.pipelineId}::uuid, ${step.stageId}::uuid, ${render(step.title) || "New deal"}, ${step.value})`));
          break;
        }
        case "stop_if": {
          const [row] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_condition(${e.id}, ${step.condition}, ${step.tag}) as ok`));
          if (row?.ok) {
            await advance(i + 1, "completed", null, null, "stopped", describeStep(step));
            return "completed";
          }
          kind = "step";
          detail = `${describeStep(step)}: no, continuing`;
          break;
        }
        case "webhook": {
          const c = e.contact;
          const payload = {
            event: "workflow.webhook",
            workflow_id: e.workflow_id,
            step_id: step.id,
            sent_at: (deps.now?.() ?? new Date()).toISOString(),
            location: { id: e.sub_account_id, name: e.location_name },
            contact: {
              id: e.contact_id,
              first_name: c.first_name,
              last_name: c.last_name,
              email: c.email,
              phone: c.phone,
              company_name: c.company_name,
              tags: c.tags ?? [],
              custom_fields: c.custom_fields ?? {},
            },
          };
          const res = await sendWebhook(step.url, payload, step.secret, { fetch: deps.fetch, lookup: deps.lookup, now: deps.now, timeoutMs: timeouts.webhook });
          if (!res.ok) {
            kind = "send_failed";
            detail = `${describeStep(step)}: ${res.error}`;
          } else detail = `${describeStep(step)}: delivered (${res.status})`;
          break;
        }
        case "custom_webhook": {
          const url = renderEscaped(step.url, encodeURIComponent).trim();
          const body = step.method === "GET" ? "" : renderEscaped(step.body, step.contentType === "json" ? (v) => JSON.stringify(v).slice(1, -1) : step.contentType === "form" ? encodeURIComponent : (v) => v);
          if (step.contentType === "json" && body.trim()) {
            try {
              JSON.parse(body);
            } catch {
              kind = "send_failed";
              detail = `${describeStep(step)}: the body isn't valid JSON once merge fields are filled in`;
              break;
            }
          }
          const headers = step.headers.map((h) => ({ key: h.key, value: render(h.value) }));
          const res = await sendCustomWebhook({ method: step.method, url, headers, body, contentType: step.contentType }, { fetch: deps.fetch, lookup: deps.lookup, timeoutMs: timeouts.webhook });
          await run((tx) => tx.execute(sql`select app.workflow_webhook_response(${e.id}, ${JSON.stringify(res.response)}::jsonb)`));
          (ctx as Record<string, unknown>).webhook_response = res.response;
          if (!res.ok) {
            kind = "send_failed";
            detail = `${describeStep(step)}: ${res.error}`;
            break;
          }
          const notes: string[] = [];
          for (const m of step.saveTo) {
            const value = res.response[m.path];
            if (value === undefined) {
              notes.push(`${m.path}: not in the response`);
              continue;
            }
            const u = await runUpdateField(run, e.id, m.field, value);
            if (u.skipped) notes.push(`${m.field}: ${u.detail}`);
            else if (u.shown !== null) {
              const contact = ctx.contact as Record<string, string | undefined>;
              contact[m.field] = u.shown;
              if (m.field === "first_name" || m.field === "last_name") contact.name = [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.email || contact.phone || "";
            }
          }
          detail = `${describeStep(step)}: answered ${res.status}${step.saveTo.length ? `, saved ${step.saveTo.length - notes.length} of ${step.saveTo.length} fields` : ""}${notes.length ? ` (${notes.join("; ")})` : ""}`;
          break;
        }
        case "meta_event": {
          const r = await runMetaEventStep(run, e.id, step, render, { fetch: deps.fetch, now, timeoutMs: deps.metaTimeoutMs });
          if (r.retryAt) {
            // Server error, rate limit or timeout: this step runs again later.
            await advance(i, "active", r.retryAt, null, "send_failed", r.detail);
            return "waiting";
          }
          kind = r.kind;
          detail = r.detail;
          break;
        }
        case "register_webinar": {
          const [row] = await run((tx) => tx.execute<{ w: { kind: string; starts_at: string | null; daily_times: string[]; timezone: string; duration_minutes: number; schedule: unknown } | null }>(sql`select app.workflow_webinar(${e.id}, ${step.webinarId}::uuid) as w`));
          const w = row?.w;
          const session = w
            ? upcomingSessions({ kind: w.kind, startsAt: w.starts_at, dailyTimes: w.daily_times ?? [], timezone: w.timezone, durationMinutes: w.duration_minutes, schedule: cleanSchedule(w.schedule) }, now(), 1)[0]
            : undefined;
          if (!session) {
            kind = "skipped";
            detail = `${describeStep(step)}: ${w ? "no upcoming session" : "webinar not found"}`;
            break;
          }
          const [reg] = await run((tx) => tx.execute<{ id: string | null }>(sql`select app.workflow_register_webinar(${e.id}, ${step.webinarId}::uuid, ${session.toISOString()}::timestamptz) as id`));
          detail = `${describeStep(step)}: ${reg?.id ? `registered for ${session.toISOString().slice(0, 16).replace("T", " ")} UTC` : "couldn't register"}`;
          // Their room link is known now.
          if (reg?.id && usesFunnel) await loadFunnel().catch(() => {});
          break;
        }
        case "start_workflow": {
          const [row] = UUID.test(step.workflowId) ? await run((tx) => tx.execute<{ r: string }>(sql`select app.workflow_start_other(${e.id}, ${step.workflowId}::uuid) as r`)) : [];
          const r = row?.r ?? "missing";
          if (r !== "started") {
            kind = "skipped";
            detail = `${detail}: ${START_SKIPPED[r as keyof typeof START_SKIPPED] ?? r}`;
          }
          break;
        }
        case "end_workflow": {
          const target = UUID.test(step.workflowId) ? step.workflowId : null;
          const [row] = step.workflowId && !target ? [] : await run((tx) => tx.execute<{ n: number }>(sql`select app.workflow_end_other(${e.id}, ${target}::uuid) as n`));
          const n = Number(row?.n ?? 0);
          detail = `${detail}: ${n === 0 ? "no runs to end" : n === 1 ? "ended 1 run" : `ended ${n} runs`}`;
          break;
        }
        case "ai_prompt": {
          const r = await runAiPrompt(run, e.id, render(step.prompt), deps);
          if ("skip" in r) {
            kind = "skipped";
            detail = `${detail}: ${r.skip}`;
            break;
          }
          (ctx as Record<string, unknown>).ai = { answer: r.answer };
          detail = `${detail}: “${r.answer.length > 80 ? `${r.answer.slice(0, 80)}…` : r.answer}”`;
          if (step.saveTo === "field") {
            const u = await runUpdateField(run, e.id, step.target, r.answer);
            if (u.skipped) {
              kind = "skipped";
              detail = `${detail} (not saved: ${u.detail})`;
            } else if (u.shown !== null) {
              const contact = ctx.contact as Record<string, string | undefined>;
              contact[step.target] = u.shown;
              if (step.target === "first_name" || step.target === "last_name") contact.name = [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.email || contact.phone || "";
            }
          } else if (step.saveTo === "custom_value") {
            const [row] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_set_custom_value(${e.id}, ${step.target}, ${r.answer}) as ok`));
            if (row?.ok !== true) {
              kind = "skipped";
              detail = `${detail} (not saved: the account has no custom value with that key)`;
            } else ctx.custom_values = { ...ctx.custom_values, [step.target]: r.answer };
          }
          break;
        }
        case "update_custom_value": {
          const value = render(step.value).slice(0, 5000);
          const [row] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_set_custom_value(${e.id}, ${step.key}, ${value}) as ok`));
          if (row?.ok !== true) {
            kind = "skipped";
            detail = `${detail}: the account has no custom value with that key`;
            break;
          }
          ctx.custom_values = { ...ctx.custom_values, [step.key]: value }; // later steps of this run see the new value
          break;
        }
        case "save_object_record": {
          const [row] = await run((tx) =>
            tx.execute<{ t: { fields: { key: string; label: string; type: string; options: string[] }[]; record: { id: string; name: string; values: Record<string, unknown> } | null } | null }>(
              sql`select app.workflow_object_target(${e.id}, ${step.objectId}::uuid) as t`,
            ),
          );
          const target = row?.t;
          if (!target) {
            kind = "skipped";
            detail = `${detail}: the custom object was deleted`;
            break;
          }
          const existing = step.mode === "update" ? target.record : null;
          const name = render(step.name).trim().slice(0, 200);
          if (!existing && !name) {
            kind = "skipped";
            detail = `${detail}: the record's name came out empty`;
            break;
          }
          // Only fields that came out non-empty change; each must fit its field (checked like the record form).
          const raw = Object.fromEntries(step.values.map((v) => [v.key, render(v.value).trim()] as const).filter(([, v]) => v !== ""));
          let values: Record<string, unknown>;
          try {
            values = objectRecordValues(target.fields, existing?.values ?? {}, raw);
          } catch (error) {
            kind = "skipped";
            detail = `${detail}: ${error instanceof Error ? error.message : "a value doesn't fit its field"}`;
            break;
          }
          const [saved] = await run((tx) =>
            tx.execute<{ id: string | null }>(sql`select app.workflow_save_object_record(${e.id}, ${step.objectId}::uuid, ${existing?.id ?? null}::uuid, ${name}, ${JSON.stringify(values)}::jsonb) as id`),
          );
          if (!saved?.id) {
            kind = "skipped";
            detail = `${detail}: the record couldn't be saved`;
            break;
          }
          detail = `${existing ? "Updated" : "Added"} ${name || existing?.name || "a record"}`;
          if (/\{\{\s*record\./i.test(JSON.stringify(steps))) {
            const [r] = await run((tx) => tx.execute<{ r: Parameters<typeof recordMergeFields>[0] | null }>(sql`select app.workflow_record_context(${e.id}) as r`));
            if (r?.r) (ctx as Record<string, unknown>).record = recordMergeFields(r.r); // later steps see the saved record
          }
          break;
        }
        case "goal": {
          // Reached the normal way: they haven't reached the goal yet (or it would have jumped past this step).
          const words = `${GOAL_WORDS[step.goal]}${step.goal === "tag_added" ? ` “${step.tag}”` : ""}`;
          if (step.goal === "tag_added" && (e.contact.tags ?? []).some((t) => t.toLowerCase() === step.tag.toLowerCase())) {
            detail = `Goal: ${words}: they already have it`;
            break;
          }
          if (step.ifNotMet === "end") {
            await advance(i + 1, "completed", null, null, "stopped", `Goal not reached (${words}): ended`);
            return "completed";
          }
          if (step.ifNotMet === "wait" && !testRun) {
            skipMessages = false;
            // Parked here until the goal marks the run (that wakes it at once and it goes on after this step).
            await advance(i, "active", new Date(now().getTime() + 3650 * 86_400_000), null, "waiting", `Goal: waiting until ${words}`);
            return "waiting";
          }
          kind = step.ifNotMet === "wait" ? "skipped" : "step";
          detail = step.ifNotMet === "wait" ? `Goal: ${words}: not waited for in a test run` : `Goal not reached yet (${words}): carrying on`;
          break;
        }
        case "go_to": {
          // Only main (top-level) steps can be gone to; the builder and the save check enforce it too.
          const at = steps.some((t) => t.id === step.stepId && t.id !== step.id) ? programPositions(steps).get(step.stepId) : undefined;
          if (at === undefined) {
            kind = "skipped";
            detail = `${detail}: that step is gone`;
            break;
          }
          const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.workflow_goto(${e.id}, ${step.id}, ${step.times}) as n`));
          const n = Number(row?.n ?? 0);
          if (n === 0) {
            detail = `${detail}: already went ${step.times} ${step.times === 1 ? "time" : "times"}, carrying on`;
            break;
          }
          i = at;
          await advance(i, "active", null, null, "step", `${detail}: to step ${steps.findIndex((t) => t.id === step.stepId) + 1} (${n} of ${step.times})`);
          continue;
        }
        case "set_dnd": {
          const [row] = await run((tx) => tx.execute<{ c: string[] }>(sql`select app.workflow_set_dnd(${e.id}, ${textArray(step.channels)}::text[], ${step.on}) as c`));
          if (!row?.c?.length) {
            kind = "skipped";
            detail = `${detail}: it already was`;
          }
          break;
        }
        case "grant_community": {
          await run((tx) => tx.execute(sql`select app.workflow_grant_community(${e.id}, ${step.communityId}::uuid)`));
          break;
        }
        case "grant_course": {
          await run((tx) => tx.execute(sql`select app.workflow_grant_course(${e.id}, ${step.courseId}::uuid)`));
          break;
        }
        case "revoke_course":
        case "revoke_community": {
          const course = step.type === "revoke_course";
          const [row] = await run((tx) =>
            course
              ? tx.execute<{ done: boolean }>(sql`select app.workflow_revoke_course(${e.id}, ${step.courseId}::uuid) as done`)
              : tx.execute<{ done: boolean }>(sql`select app.workflow_revoke_community(${e.id}, ${step.communityId}::uuid) as done`),
          );
          if (!row?.done) {
            kind = "skipped";
            detail = `${describeStep(step)}: skipped (they didn't have access)`;
          }
          break;
        }
        case "request_review": {
          // Reputation (docs/REPUTATION.md): the account's message with a private rating link, through the chosen channel.
          const channel = step.channel;
          const to = channel === "email" ? e.contact.email : e.contact.phone;
          const skip = (why: string) => {
            kind = "skipped";
            detail = `${describeStep(step)}: ${why}`;
          };
          if (skipMessages) {
            skip("skipped (event time passed)");
            break;
          }
          if (!origin) {
            skip("the app address isn't set");
            break;
          }
          if (channel !== "email") {
            const [ready] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.messaging_channel_ready(${e.sub_account_id}::uuid, ${channel}) as ok`));
            if (!ready?.ok) {
              skip(`${channel === "whatsapp_qr" ? "WhatsApp (QR)" : "WhatsApp"} isn't connected`);
              break;
            }
          }
          if (channel === "email" && e.contact.unsubscribed) {
            skip("contact unsubscribed from email");
            break;
          }
          if ((e.contact.dnd ?? []).includes(channel === "email" ? "email" : "whatsapp")) {
            skip(`Do not disturb is on for ${channel === "email" ? "email" : "WhatsApp"}`);
            break;
          }
          if (!to || (channel !== "email" && to.replace(/\D/g, "").length < 8)) {
            skip(`contact has no ${channel === "email" ? "email" : "phone number"}`);
            break;
          }
          const token = newReviewToken();
          const [row] = await run((tx) => tx.execute<{ r: { skip?: string; message?: string | null; subject?: string | null; business?: string | null } }>(sql`select app.workflow_review_request(${e.id}, ${channel}, ${token}) as r`));
          const r = row?.r ?? { skip: "not_found" };
          if (r.skip) {
            skip(
              { no_link: "add your review link under Reputation first", recent: "asked for a review in the last 7 days", off: "Reputation is turned off for this account" }[r.skip] ??
                "contact not found",
            );
            break;
          }
          const subject = channel === "email" ? r.subject || DEFAULT_REVIEW_SUBJECT : null;
          const body = reviewMessage(r.message || DEFAULT_REVIEW_MESSAGE, { firstName: e.contact.first_name, business: r.business || "us", link: `${origin}${reviewLinkPath(token)}` });
          const limit = queueLimit(e.plan, channel);
          const messageId = await run(async (tx) => {
            if (limit !== null) await oneAtATime(tx, `workflow-queue:${e.agency_id}`); // the plan's monthly limit is counted, then used
            const [m] = await tx.execute<{ id: string }>(sql`select app.workflow_queue_message(${e.id}, ${channel}, ${subject}, ${body}, ${limit}) as id`);
            return m!.id;
          });
          const result = await deliverMessage(statementByStatement(run), { messageId, subAccountId: e.sub_account_id, channel, to, subject, body }, sendDeps);
          if (result === "failed") {
            kind = "send_failed";
            detail = `${describeStep(step)}: couldn't send (see the conversation)`;
          } else detail = `${describeStep(step)}: sent`;
          break;
        }
        case "social_reply_comment":
        case "social_private_reply":
        case "social_send_dm": {
          if (skipMessages) {
            kind = "skipped";
            detail = `${describeStep(step)}: skipped (event time passed)`;
            break;
          }
          const what = step.type === "social_reply_comment" ? "comment_reply" : step.type === "social_private_reply" ? "private_reply" : "dm";
          const [row] = await run((tx) => tx.execute<{ r: { message_id?: string; skip?: string } | null }>(sql`select app.workflow_social_queue(${e.id}::uuid, ${what}, ${render(step.body).trim()}) as r`));
          const messageId = row?.r?.message_id;
          if (!messageId) {
            kind = "skipped";
            detail = `${describeStep(step)}: ${row?.r?.skip ?? "couldn't queue it"}`;
            break;
          }
          const sent = await deliverSocialMessage(statementByStatement(run), messageId, { fetch: http });
          if (sent === "failed") {
            kind = "send_failed";
            detail = `${describeStep(step)}: couldn't send (see the conversation)`;
          } else detail = `${describeStep(step)}: ${sent === "queued" ? "Meta is busy, it will be retried" : "sent"}`;
          break;
        }
        case "send_email":
        case "send_whatsapp":
        case "send_whatsapp_template": {
          const channel = step.type === "send_email" ? "email" : step.type === "send_whatsapp" && step.channel === "qr" ? "whatsapp_qr" : "whatsapp";
          // A WhatsApp group contact (no phone): its group id, sent only from the number in the group.
          const group =
            channel === "whatsapp_qr" && !e.contact.phone
              ? (await run((tx) => tx.execute<{ jid: string; channel_id: string | null }>(sql`select * from app.contact_wa_group(${e.contact_id}::uuid)`)))[0]
              : undefined;
          const to = channel === "email" ? e.contact.email : (group?.jid ?? e.contact.phone);
          if (skipMessages) {
            kind = "skipped";
            detail = `${describeStep(step)}: skipped (event time passed)`;
            break;
          }
          // Template copy that was never edited ("[EDIT]" markers, [bracket placeholders]): never send it to a real contact.
          const marks = findPlaceholders(step);
          if (marks.length) {
            kind = "skipped";
            detail = `${describeStep(step)}: not sent, the message still has placeholder copy marked ${listPlaceholders(marks)}`;
            break;
          }
          // No WhatsApp connected: skip the message (the rest of the workflow still runs).
          if (channel !== "email") {
            const [ready] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.messaging_channel_ready(${e.sub_account_id}::uuid, ${channel}) as ok`));
            if (!ready?.ok) {
              kind = "skipped";
              detail = `${describeStep(step)}: ${channel === "whatsapp_qr" ? "WhatsApp (QR)" : "WhatsApp"} isn't connected`;
              break;
            }
          }
          if (channel === "email" && e.contact.unsubscribed) {
            kind = "skipped";
            detail = `${describeStep(step)}: contact unsubscribed from email`;
            break;
          }
          if ((e.contact.dnd ?? []).includes(channel === "email" ? "email" : "whatsapp")) {
            kind = "skipped";
            detail = `${describeStep(step)}: Do not disturb is on for ${channel === "email" ? "email" : "WhatsApp"}`;
            break;
          }
          if (group && !group.channel_id) {
            kind = "skipped";
            detail = `${describeStep(step)}: the WhatsApp group is turned off`;
            break;
          }
          if (!to || (channel !== "email" && to.replace(/\D/g, "").length < 8)) {
            kind = "skipped";
            detail = `${describeStep(step)}: contact has no ${channel === "email" ? "email" : "phone number"}`;
            break;
          }
          const subject = step.type === "send_email" ? render(step.subject) : null;
          const tpl = step.type === "send_whatsapp_template" || (step.type === "send_whatsapp" && step.channel === "api" && step.template) ? step : null;
          const template = tpl
            ? {
                name: tpl.template,
                language: tpl.language,
                params: tpl.params.map(render),
                header: "header" in tpl && tpl.header ? render(tpl.header) : null,
                urlButtons: "urlButtons" in tpl ? tpl.urlButtons.map((b) => ({ index: b.index, param: render(b.param) })) : [],
              }
            : undefined;
          // Designed emails: merge tags filled per contact, text version stored on the message.
          const design = step.type === "send_email" && step.design ? fillDesign(isHtmlDesign(step.design) ? { ...step.design, html: onDomain(step.design.html) } : step.design, render) : undefined;
          const body = template ? `[Template ${template.name}] ${template.params.join(" · ")}` : design ? renderEmailText(design) : render((step as { body: string }).body);
          const limit = queueLimit(e.plan, channel);
          const messageId = await run(async (tx) => {
            if (limit !== null) await oneAtATime(tx, `workflow-queue:${e.agency_id}`); // the plan's monthly limit is counted, then used
            const [row] = await tx.execute<{ id: string }>(sql`select app.workflow_queue_message(${e.id}, ${channel}, ${subject}, ${body}, ${limit}) as id`);
            // Which automation email this is ("Email opened or link clicked" triggers can pick it).
            if (channel === "email" && step.type === "send_email") await tx.execute(sql`select app.workflow_email_source(${row!.id}, ${e.id}, ${step.id}, ${step.templateId ?? null})`);
            return row!.id;
          });
          // Automation emails are marketing: unsubscribe footer, postal address and one-click headers.
          const qrFrom = step.type === "send_whatsapp" && channel === "whatsapp_qr" ? step.qrFrom : "auto";
          // "closer": the booked closer's number (app.workflow_closer), then the contact owner's, as "owner" does.
          const closer = !group && qrFrom === "closer" ? ((await run((tx) => tx.execute<{ id: string | null }>(sql`select app.workflow_closer(${e.id}) as id`)))[0]?.id ?? null) : null;
          const qr = group?.channel_id
            ? { channelId: group.channel_id }
            : qrFrom === "closer"
              ? { ownerFirst: true, ...(closer ? { userId: closer } : {}) }
              : qrFrom === "owner"
                ? { ownerFirst: true }
                : qrFrom !== "auto"
                  ? { channelId: qrFrom }
                  : undefined;
          const q: QueuedMessage = { messageId, subAccountId: e.sub_account_id, channel, to, subject, body, template, ...(channel === "email" ? { marketing: { contactId: e.contact_id, origin, publicOrigin: origin }, design } : {}), ...(qr ? { qr } : {}) };
          const result = await deliverMessage(statementByStatement(run), q, sendDeps);
          if (result === "failed") {
            kind = "send_failed";
            detail = `${describeStep(step)}: couldn't send (see the conversation)`;
          }
          break;
        }
      }
      i += 1;
      await advance(i, "active", null, null, kind, detail);
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      const message = code === "P0004" ? "Monthly message limit reached on the current plan" : ((error as Error).message ?? "Step failed").slice(0, 300);
      console.error("workflow step failed", error);
      await advance(i, "failed", null, message, "failed", `${describeStep(step)}: ${message}`);
      return "failed";
    } finally {
      release?.();
    }
  }
  // Very long chains continue on the next run.
  await advance(i, "active", null, null, "paused", "Continuing on the next run");
  return "waiting";
}

/**
 * Claims a batch of due runs and works on several at once (workflowConcurrency), each database step its own short
 * transaction. A claimed run is locked in the database (locked_until, 5 minutes: longer than any request lives) until the
 * whole batch is done, so no other tick can take it meanwhile, whatever makes it due. One contact's runs go one after
 * another. After `deadline` (Date.now()) no step starts: runs not begun are given back, due at once.
 */
export async function runDueWorkflows(pool: Runner, deps: RunDeps = {}, limit = 50, opts: { concurrency?: number; deadline?: number } = {}) {
  const run = limitTransactions(pool, Math.max(1, poolMax() - 1));
  const deadline = opts.deadline ?? Number.MAX_SAFE_INTEGER;
  const due = await run((tx) => tx.execute<Claimed>(sql`select * from app.claim_workflow_runs(${limit})`));
  const results = { claimed: due.length, completed: 0, waiting: 0, failed: 0, released: 0 };
  if (!due.length) return results;
  const accounts = await accountMergeDetails(run, due.map((e) => e.sub_account_id)).catch(() => new Map<string, AccountMergeDetails>());
  const mailboxes = new Map<string, Promise<boolean>>();
  const batch: Batch = {
    originsFor: clientOriginsForRun(run),
    ownMailbox: (id) => {
      const known = mailboxes.get(id);
      if (known) return known;
      const asked = run((tx) => tx.execute<{ provider: string }>(sql`select provider from app.email_sender(${id}::uuid, '')`)).then(([row]) => row?.provider === "custom_smtp", () => true);
      mailboxes.set(id, asked);
      return asked;
    },
    sending: keyedLimit(),
    deadline,
  };
  const byContact = new Map<string, Claimed[]>();
  for (const e of due) {
    const account = accounts.get(e.sub_account_id);
    Object.assign(e, { location_phone: account?.phone, location_address: account?.address });
    byContact.set(e.contact_id, [...(byContact.get(e.contact_id) ?? []), e]);
  }
  const done: string[] = [];
  const unstarted: string[] = [];
  await inParallel([...byContact.values()], opts.concurrency ?? workflowConcurrency(), async (e) => {
    if (Date.now() > deadline) {
      unstarted.push(e.id);
      return;
    }
    try {
      results[await runEnrollment(run, e, deps, batch, accounts.get(e.sub_account_id)?.timezone)] += 1;
      done.push(e.id);
    } catch (error) {
      // What it last did may not be written down (the database was out of reach): it stays locked, and is tried again
      // when the lock runs out rather than at once.
      console.error("workflow run crashed", error);
      results.failed += 1;
    }
  });
  results.released = unstarted.length;
  await run((tx) => tx.execute(sql`select app.release_workflow_runs(${textArray(done)}::uuid[], ${textArray(unstarted)}::uuid[])`)).catch((error) => console.error("releasing workflow runs failed", error));
  return results;
}

/** {{record.*}} values as text: lists joined, numbers in Indian grouping, yes / no for checkboxes. */
export function recordMergeFields(r: { name: string; object: string; values: Record<string, unknown>; fields: { key: string; type: string }[] }): Record<string, string> {
  const out: Record<string, string> = { name: r.name, object: r.object };
  for (const f of r.fields) {
    const v = r.values[f.key];
    out[f.key] =
      v === null || v === undefined
        ? ""
        : Array.isArray(v)
          ? v.map(String).join(", ")
          : typeof v === "number"
            ? v.toLocaleString("en-IN")
            : typeof v === "boolean"
              ? v ? "Yes" : "No"
              : String(v);
  }
  return out;
}
