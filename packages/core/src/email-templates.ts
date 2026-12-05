import { emailTemplates, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { emailDesignSchema, STARTER_EMAIL_TEMPLATES, type EmailDesign } from "./email-design";
import { cleanDesign } from "./email-html";
import { UserFacingError } from "./errors";
import { descNullsLast } from "./sql-order";

/**
 * The email template library (docs/EMAIL-TEMPLATES.md): saved designs (subject + blocks) that broadcasts and automation
 * emails start from. Using a template copies it, so editing a template never changes emails already set up.
 */

export type EmailTemplate = { id: string; name: string; subject: string; design: EmailDesign; updatedAt: Date };
/** A template as the pickers show it: a saved one, or a starter (`starter:<key>`). */
export type EmailTemplateChoice = { id: string; name: string; subject: string; design: EmailDesign; starter: boolean };

export const emailTemplateInput = z.object({
  name: z.string().trim().min(1, "Name the template").max(120),
  subject: z.string().trim().max(300).default(""),
  design: emailDesignSchema,
});

const denied = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501";
const duplicate = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "23505";
const parseDesign = (d: unknown): EmailDesign => {
  const r = emailDesignSchema.safeParse(d);
  return r.success ? r.data : { version: 1, brandColor: "#4f46e5", background: "#f4f4f7", preheader: "", blocks: [] };
};

export async function listEmailTemplates(tx: UserTx, subAccountId: string): Promise<EmailTemplate[]> {
  const rows = await tx
    .select({ id: emailTemplates.id, name: emailTemplates.name, subject: emailTemplates.subject, design: emailTemplates.design, updatedAt: emailTemplates.updatedAt })
    .from(emailTemplates)
    .where(eq(emailTemplates.subAccountId, subAccountId))
    .orderBy(descNullsLast(emailTemplates.updatedAt))
    .limit(200);
  return rows.map((r) => ({ ...r, design: parseDesign(r.design) }));
}

/** Saved templates first, then the starters. */
export async function emailTemplateChoices(tx: UserTx, subAccountId: string): Promise<EmailTemplateChoice[]> {
  const saved = await listEmailTemplates(tx, subAccountId);
  return [
    ...saved.map((t) => ({ id: t.id, name: t.name, subject: t.subject, design: t.design, starter: false })),
    ...STARTER_EMAIL_TEMPLATES.map((t) => ({ id: `starter:${t.key}`, name: t.name, subject: t.subject, design: t.design, starter: true })),
  ];
}

export async function getEmailTemplate(tx: UserTx, subAccountId: string, id: string): Promise<EmailTemplate | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [r] = await tx.select().from(emailTemplates).where(and(eq(emailTemplates.subAccountId, subAccountId), eq(emailTemplates.id, id)));
  return r ? { id: r.id, name: r.name, subject: r.subject, design: parseDesign(r.design), updatedAt: r.updatedAt } : null;
}

/** Creates a template, or updates it when `id` is given. Returns its id. */
export async function saveEmailTemplate(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof emailTemplateInput> & { id?: string | null }): Promise<string> {
  const parsed = emailTemplateInput.parse(input);
  const data = { ...parsed, design: cleanDesign(parsed.design) };
  try {
    if (input.id) {
      const rows = await tx
        .update(emailTemplates)
        .set({ name: data.name, subject: data.subject, design: data.design })
        .where(and(eq(emailTemplates.subAccountId, scope.subAccountId), eq(emailTemplates.id, input.id)))
        .returning({ id: emailTemplates.id });
      if (!rows.length) throw new UserFacingError("That template isn't there any more, or you can't change it.");
      return rows[0]!.id;
    }
    const [row] = await tx
      .insert(emailTemplates)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: data.name, subject: data.subject, design: data.design, createdBy: scope.userId })
      .returning({ id: emailTemplates.id });
    return row!.id;
  } catch (error) {
    if (duplicate(error)) throw new UserFacingError(`There's already a template called "${data.name}". Pick another name.`);
    if (denied(error)) throw new UserFacingError("Only people who send broadcasts or edit automations can save templates.");
    throw error;
  }
}

export async function deleteEmailTemplate(tx: UserTx, subAccountId: string, id: string) {
  try {
    const rows = await tx.delete(emailTemplates).where(and(eq(emailTemplates.subAccountId, subAccountId), eq(emailTemplates.id, id))).returning({ id: emailTemplates.id });
    if (!rows.length) throw new UserFacingError("That template isn't there any more, or you can't delete it.");
  } catch (error) {
    if (denied(error)) throw new UserFacingError("Only people who send broadcasts or edit automations can delete templates.");
    throw error;
  }
}
