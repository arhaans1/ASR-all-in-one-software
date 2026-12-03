import "server-only";
import { visibleModules } from "@asr/core";
import { notFound } from "next/navigation";
import { requireSubAccount } from "@/lib/session";

/** The email template library is for people who send email from the account: Conversations (broadcasts) or Automations. */
export async function requireEmailSender(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!visibleModules(ctx.level, ctx.modules).some((m) => m.key === "conversations" || m.key === "automations")) notFound();
  const canEdit = ctx.level === "platform_admin" || ctx.permissions.includes("conversations.broadcast") || ctx.permissions.includes("automations.edit");
  return { ctx, canEdit };
}
