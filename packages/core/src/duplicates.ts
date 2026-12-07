/**
 * "Duplicate" (GHL's Clone) for automations, forms, broadcasts and email templates (docs/DUPLICATE.md). Each copy is
 * made as the signed-in person (row-level security: they need the same access as for creating one) in the same client
 * account, named "<name> (copy)", "<name> (copy 2)", … Automations and broadcasts are copied as drafts. Nothing that
 * happened to the original comes along (runs, submissions, recipients, stats).
 */
import { broadcasts, emailTemplates, forms, workflows, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getEmailTemplate, saveEmailTemplate } from "./email-templates";
import { isPermissionDenied, UserFacingError } from "./errors";
import { formFieldSchema, formSettingsSchema, NEW_FORM_SETTINGS, type FormField, type FormSettings } from "./form-schema";
import { createForm } from "./forms";
import { newInboundKey } from "./inbound-webhook";

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** "Welcome (copy)", or "Welcome (copy 3)" when those are taken. Copying "Welcome (copy)" gives "Welcome (copy 2)". */
export function copyName(name: string, taken: readonly string[], max = 120): string {
  const base = name.trim().replace(/ \(copy(?: \d+)?\)$/, "").trim() || name.trim();
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (copy)" : ` (copy ${n})`;
    const candidate = `${base.slice(0, max - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

function rethrow(error: unknown, what: string): never {
  if (isPermissionDenied(error)) throw new UserFacingError(`You don't have access to add ${what} here.`);
  throw error;
}

/** A draft copy of an automation: trigger, steps and goals. A copy with the "Inbound webhook" trigger gets its own URL. */
export async function duplicateWorkflow(tx: UserTx, scope: Scope, workflowId: string): Promise<string> {
  const [orig] = await tx.select().from(workflows).where(and(eq(workflows.subAccountId, scope.subAccountId), eq(workflows.id, workflowId)));
  if (!orig) throw new UserFacingError("That automation isn't there any more.");
  const names = await tx.select({ name: workflows.name }).from(workflows).where(eq(workflows.subAccountId, scope.subAccountId));
  const inbound = (orig.trigger as { type?: unknown }).type === "inbound_webhook";
  try {
    const [row] = await tx
      .insert(workflows)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: copyName(orig.name, names.map((n) => n.name)),
        status: "draft",
        trigger: orig.trigger,
        steps: orig.steps,
        exitOn: orig.exitOn,
        folder: orig.folder,
        inboundKey: inbound ? newInboundKey() : null,
        createdBy: scope.userId,
      })
      .returning({ id: workflows.id });
    return row!.id;
  } catch (error) {
    rethrow(error, "automations");
  }
}

/**
 * A copy of a form: its questions and settings (theme, redirect, notifications, confirmation email, scoring). The copy
 * is live straight away, with its own link and embed code; answers go to the same contact fields as the original's.
 */
export async function duplicateForm(tx: UserTx, scope: Scope, formId: string): Promise<string> {
  const [orig] = await tx.select().from(forms).where(and(eq(forms.subAccountId, scope.subAccountId), eq(forms.id, formId)));
  if (!orig) throw new UserFacingError("That form isn't there any more.");
  const names = await tx.select({ name: forms.name }).from(forms).where(eq(forms.subAccountId, scope.subAccountId));
  // As saved; when an older form no longer matches the current shape, it is copied as stored (the builder reads it the same way).
  const parsedFields = z.array(formFieldSchema).safeParse(orig.fields);
  const fields = parsedFields.success ? parsedFields.data : (orig.fields as unknown as FormField[]);
  const parsedSettings = formSettingsSchema.safeParse({ ...NEW_FORM_SETTINGS, ...orig.settings });
  const settings = parsedSettings.success ? parsedSettings.data : ({ ...NEW_FORM_SETTINGS, ...orig.settings } as FormSettings);
  return createForm(tx, scope, copyName(orig.name, names.map((n) => n.name)), { fields, settings });
}

/** A draft copy of a broadcast: channel, subject, message or design, WhatsApp template and audience. */
export async function duplicateBroadcast(tx: UserTx, scope: Scope, broadcastId: string): Promise<string> {
  const [orig] = await tx.select().from(broadcasts).where(and(eq(broadcasts.subAccountId, scope.subAccountId), eq(broadcasts.id, broadcastId)));
  if (!orig) throw new UserFacingError("That broadcast isn't there any more.");
  const names = await tx.select({ name: broadcasts.name }).from(broadcasts).where(eq(broadcasts.subAccountId, scope.subAccountId));
  try {
    const [row] = await tx
      .insert(broadcasts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: copyName(orig.name, names.map((n) => n.name)),
        channel: orig.channel,
        template: orig.template,
        subject: orig.subject,
        body: orig.body,
        design: orig.design,
        templateId: orig.templateId,
        audience: orig.audience,
        abTest: orig.abTest,
        createdBy: scope.userId,
      })
      .returning({ id: broadcasts.id });
    return row!.id;
  } catch (error) {
    rethrow(error, "broadcasts");
  }
}

/** A copy of a saved email template (template names are unique in an account, so the copy is numbered). */
export async function duplicateEmailTemplate(tx: UserTx, scope: Scope, templateId: string): Promise<string> {
  const orig = await getEmailTemplate(tx, scope.subAccountId, templateId);
  if (!orig) throw new UserFacingError("That template isn't there any more.");
  const names = await tx.select({ name: emailTemplates.name }).from(emailTemplates).where(eq(emailTemplates.subAccountId, scope.subAccountId));
  return saveEmailTemplate(tx, scope, { name: copyName(orig.name, names.map((n) => n.name)), subject: orig.subject, design: orig.design });
}
