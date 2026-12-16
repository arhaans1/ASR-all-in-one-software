import { canManage, type SubAccountAccess } from "@asr/core";

/**
 * What a person may do with automations in a client account, for buttons and menus (row-level security decides for
 * real): admins change them; deleting also needs "Delete automations" (automations.delete). Platform staff with the
 * agency's support grant can do both, as the database lets them.
 */
export function automationAccess(ctx: Pick<SubAccountAccess, "level" | "permissions">) {
  const manage = canManage(ctx.level);
  return { manage, delete: manage && (ctx.level === "platform_admin" || ctx.permissions.includes("automations.delete")) };
}
