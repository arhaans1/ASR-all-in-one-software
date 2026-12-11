/** Whether someone may schedule or post without sending for approval (null permissions: the platform owner). */
export function canScheduleSocial(permissions: readonly string[] | null, requireApproval: boolean) {
  if (!permissions) return true;
  return permissions.includes("social.publish") && (!requireApproval || permissions.includes("social.approve"));
}

/** Whether someone may write posts (Bulk upload and New post in the planner's header). */
export function canCreateSocial(ctx: { level: string; permissions: readonly string[] }) {
  return ctx.level === "platform_admin" || ctx.permissions.includes("social.create");
}
