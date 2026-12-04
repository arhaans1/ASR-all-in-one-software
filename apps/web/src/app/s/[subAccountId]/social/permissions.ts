/** Whether someone may schedule or post without sending for approval (null permissions: the platform owner). */
export function canScheduleSocial(permissions: readonly string[] | null, requireApproval: boolean) {
  if (!permissions) return true;
  return permissions.includes("social.publish") && (!requireApproval || permissions.includes("social.approve"));
}
