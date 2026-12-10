"use server";

import { deleteEmailTemplate, duplicateEmailTemplate, emailTemplateChoices, saveEmailTemplate, visibleModules, writeEmail, type EmailDesign, type EmailDraft, type EmailTemplateChoice } from "@asr/core";
import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

/** The email template library (docs/EMAIL-TEMPLATES.md), used from broadcasts and automation emails. The database checks who may write. */
const library = (sub: string) => `/s/${sub}/broadcasts/templates`;

async function requireSender(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!visibleModules(ctx.level, ctx.modules).some((m) => m.key === "conversations" || m.key === "automations")) notFound();
  return ctx;
}

export async function emailTemplateChoicesAction(subAccountId: string): Promise<DataResult<EmailTemplateChoice[]>> {
  return runDataAction(async () => {
    await requireSender(subAccountId);
    return asUser((tx) => emailTemplateChoices(tx, subAccountId));
  });
}

export async function saveEmailTemplateAction(subAccountId: string, input: { id?: string | null; name: string; subject: string; design: EmailDesign }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireSender(subAccountId);
    const id = await asUser((tx) => saveEmailTemplate(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input));
    revalidatePath(library(subAccountId));
    return id;
  });
}

export async function deleteEmailTemplateAction(subAccountId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSender(subAccountId);
    await asUser((tx) => deleteEmailTemplate(tx, subAccountId, id));
    revalidatePath(library(subAccountId));
    return null;
  });
}

/** "Duplicate": a copy of a saved template (docs/DUPLICATE.md). Returns the copy's id. */
export async function duplicateEmailTemplateAction(subAccountId: string, id: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireSender(subAccountId);
    const copy = await asUser((tx) => duplicateEmailTemplate(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, id));
    revalidatePath(library(subAccountId));
    return copy;
  });
}

/** "Write with AI" in the email designer (docs/EMAIL-TEMPLATES.md): a draft from the account's own AI key, nothing saved. */
export async function writeEmailAction(subAccountId: string, input: { instruction: string; subject: string; current: string }): Promise<DataResult<EmailDraft>> {
  return runDataAction(async () => {
    const ctx = await requireSender(subAccountId);
    return writeEmail(asUser, { agencyId: ctx.agency.id, subAccountId }, input);
  });
}
