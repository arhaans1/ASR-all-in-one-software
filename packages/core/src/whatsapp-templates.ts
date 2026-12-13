/**
 * WhatsApp message templates on the official Cloud API: written in the app, submitted to Meta for
 * review, kept in step by Meta's webhook (message_template_status_update) and a manual Refresh,
 * and picked in the inbox, automations and broadcasts.
 *
 * Drafts are saved as the user (RLS: admins). Talking to Meta needs the client's token, so those
 * steps run with the service role after the action has checked the user's access.
 */
import { whatsappTemplates, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret } from "./ai";
import { isForeignKeyViolation, isPermissionDenied, UserFacingError } from "./errors";
import { ChannelError, createMetaTemplate, deleteMetaTemplate, listMetaTemplates, verifyWhatsAppBusinessAccount, type MetaTemplate } from "./messaging-providers";
import { templateComponents, templateInput, templateStatusFromMeta, templateVariables, type TemplateInput } from "./whatsapp-template-schema";

type Fetch = typeof fetch;

export type TemplateRow = typeof whatsappTemplates.$inferSelect;

export async function listTemplates(tx: UserTx, subAccountId: string, opts: { approvedOnly?: boolean } = {}) {
  return tx
    .select()
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.subAccountId, subAccountId), opts.approvedOnly ? eq(whatsappTemplates.status, "approved") : undefined))
    .orderBy(asc(whatsappTemplates.name), asc(whatsappTemplates.language));
}

export async function getTemplate(tx: UserTx, subAccountId: string, id: string) {
  const [row] = await tx.select().from(whatsappTemplates).where(and(eq(whatsappTemplates.subAccountId, subAccountId), eq(whatsappTemplates.id, id)));
  return row ?? null;
}

/** What a picker needs: the approved templates with their variables. */
export type TemplateChoice = { id: string; name: string; language: string; category: string; headerText: string | null; body: string; footer: string | null; variables: number; headerVariable: boolean; urlButtons: { index: number; text: string; url: string }[] };

export function templateChoice(t: TemplateRow): TemplateChoice {
  return {
    id: t.id,
    name: t.name,
    language: t.language,
    category: t.category,
    headerText: t.headerText,
    body: t.body,
    footer: t.footer,
    variables: templateVariables(t.body).length,
    headerVariable: templateVariables(t.headerText).length > 0,
    urlButtons: t.buttons.flatMap((b, index) => (b.type === "URL" && b.url?.endsWith("{{1}}") ? [{ index, text: b.text, url: b.url }] : [])),
  };
}

/** Creates or updates a draft (or a rejected template, to fix and submit again). A new one goes in folderId (else the top). */
export async function saveTemplateDraft(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, id: string | null, input: z.input<typeof templateInput>, folderId?: string | null) {
  const d = templateInput.parse(input);
  const values = {
    name: d.name,
    language: d.language,
    category: d.category,
    headerText: d.headerText || null,
    headerExample: d.headerText && templateVariables(d.headerText).length ? d.headerExample : null,
    body: d.body,
    bodyExamples: d.bodyExamples.slice(0, templateVariables(d.body).length),
    footer: d.footer || null,
    buttons: d.buttons,
  };
  try {
    if (id) {
      const rows = await tx
        .update(whatsappTemplates)
        .set(values)
        .where(and(eq(whatsappTemplates.subAccountId, scope.subAccountId), eq(whatsappTemplates.id, id)))
        .returning({ id: whatsappTemplates.id });
      if (!rows.length) throw new UserFacingError("Only drafts and rejected templates can be edited. To change an approved one, make a new template.");
      return id;
    }
    const [row] = await tx
      .insert(whatsappTemplates)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, folderId: folderId || null, ...values })
      .returning({ id: whatsappTemplates.id });
    return row!.id;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can edit WhatsApp templates.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError("There's already a template with this name and language.");
    if (isForeignKeyViolation(error)) throw new UserFacingError("That folder was deleted. Save it again to put it at the top.");
    throw error;
  }
}

// ── Talking to Meta (run withService, after the action has checked access) ──────────────

type ApiChannel = { id: string; settings: Record<string, unknown>; encrypted_secret: string };

async function apiChannel(tx: UserTx, subAccountId: string): Promise<{ wabaId: string; token: string; channelId: string }> {
  const [ch] = await tx.execute<ApiChannel>(sql`select id, settings, encrypted_secret from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
  if (!ch) throw new UserFacingError("Connect the WhatsApp API under Conversations → Channels first.");
  const wabaId = String(ch.settings.wabaId ?? "");
  if (!wabaId) throw new UserFacingError("Add your WhatsApp Business Account ID under Conversations → Channels → WhatsApp first.");
  const { accessToken } = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string };
  return { wabaId, token: accessToken, channelId: ch.id };
}

const metaError = (error: unknown, what: string) =>
  error instanceof ChannelError ? new UserFacingError(`Meta said: ${error.message}`) : error instanceof UserFacingError ? error : new UserFacingError(`Couldn't reach WhatsApp to ${what}. Try again in a minute.`);

/** Checks the WhatsApp Business Account ID with the saved token; returns the account's name. */
export async function checkWhatsAppBusinessAccount(tx: UserTx, subAccountId: string, wabaId: string, f: Fetch = fetch) {
  if (!/^\d{6,30}$/.test(wabaId)) throw new UserFacingError("The WhatsApp Business Account ID is a long number (WhatsApp Manager → Account tools, or API setup).");
  const [ch] = await tx.execute<ApiChannel>(sql`select id, settings, encrypted_secret from app.get_messaging_channel(null, ${subAccountId}::uuid, 'whatsapp')`);
  if (!ch) throw new UserFacingError("Connect the WhatsApp API first.");
  const { accessToken } = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string };
  try {
    return await verifyWhatsAppBusinessAccount(wabaId, accessToken, f);
  } catch (error) {
    throw metaError(error, "check the account");
  }
}

/** Sends a draft (or fixed rejected template) to Meta for review. */
export async function submitTemplate(tx: UserTx, t: TemplateRow, f: Fetch = fetch) {
  if (!["draft", "rejected"].includes(t.status)) throw new UserFacingError("This template has already been submitted.");
  const input: TemplateInput = templateInput.parse({
    name: t.name,
    language: t.language,
    category: t.category,
    headerText: t.headerText ?? "",
    headerExample: t.headerExample ?? "",
    body: t.body,
    bodyExamples: t.bodyExamples,
    footer: t.footer ?? "",
    buttons: t.buttons,
  });
  const { wabaId, token } = await apiChannel(tx, t.subAccountId);
  let created: { id: string; status: string };
  try {
    created = await createMetaTemplate(wabaId, token, { name: input.name, language: input.language, category: input.category, components: templateComponents(input) }, f);
  } catch (error) {
    throw metaError(error, "submit the template");
  }
  const status = templateStatusFromMeta(created.status) ?? "pending";
  await tx.execute(sql`select app.wa_template_submitted(${t.id}::uuid, ${created.id}, ${status})`);
  return status;
}

function fromMeta(m: MetaTemplate) {
  const comp = (type: string) => m.components?.find((c) => c.type === type);
  const header = comp("HEADER");
  return {
    meta_id: m.id,
    name: m.name,
    language: m.language,
    category: m.category,
    status: templateStatusFromMeta(m.status),
    reason: m.rejected_reason && m.rejected_reason !== "NONE" ? m.rejected_reason : null,
    header_text: header?.format === "TEXT" ? (header.text ?? null) : null,
    body: comp("BODY")?.text ?? "",
    footer: comp("FOOTER")?.text ?? null,
    buttons: (comp("BUTTONS")?.buttons ?? []).flatMap((b) =>
      b.type === "QUICK_REPLY" ? [{ type: "QUICK_REPLY", text: b.text }] : b.type === "URL" ? [{ type: "URL", text: b.text, url: b.url ?? "" }] : b.type === "PHONE_NUMBER" ? [{ type: "PHONE_NUMBER", text: b.text, phone: b.phone_number ?? "" }] : [],
    ),
  };
}

/** Brings in every template of the account from Meta (new ones too) with its review status. */
export async function refreshTemplates(tx: UserTx, subAccountId: string, f: Fetch = fetch) {
  const { wabaId, token } = await apiChannel(tx, subAccountId);
  let list: MetaTemplate[];
  try {
    list = await listMetaTemplates(wabaId, token, f);
  } catch (error) {
    throw metaError(error, "refresh templates");
  }
  const rows = list.map(fromMeta).filter((r) => r.status);
  const [res] = await tx.execute<{ n: number }>(sql`select app.wa_template_sync(${subAccountId}::uuid, ${JSON.stringify(rows)}::jsonb) as n`);
  return res?.n ?? 0;
}

/** Removes a submitted template at Meta (a draft has nothing there). */
export async function deleteTemplateAtMeta(tx: UserTx, t: Pick<TemplateRow, "subAccountId" | "name" | "metaId" | "status">, f: Fetch = fetch) {
  if (t.status === "draft" || !t.metaId) return;
  const { wabaId, token } = await apiChannel(tx, t.subAccountId);
  try {
    await deleteMetaTemplate(wabaId, token, t.name, t.metaId, f);
  } catch (error) {
    throw metaError(error, "delete the template");
  }
}

export async function deleteTemplate(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(whatsappTemplates).where(and(eq(whatsappTemplates.subAccountId, subAccountId), eq(whatsappTemplates.id, id))).returning({ id: whatsappTemplates.id });
  if (!rows.length) throw new UserFacingError("Only admins can delete templates.");
}

/** Webhook: Meta's review result for a template of this channel's account. */
export async function applyTemplateUpdates(tx: UserTx, subAccountId: string, updates: { metaId: string | null; name: string; language: string; event: string; reason: string | null }[]) {
  for (const u of updates) {
    const status = templateStatusFromMeta(u.event);
    if (!status) continue;
    await tx.execute(sql`select app.wa_template_status(${subAccountId}::uuid, ${u.metaId}, ${u.name}, ${u.language}, ${status}, ${u.reason})`);
  }
}
