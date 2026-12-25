import "server-only";
import { canManage, MODULES, UserFacingError, visibleModules, type SubAccountAccess } from "@asr/core";

/**
 * The same check the app's pages make (requireModule): the module is in the client account's plan
 * and turned on for this person; with `admin`, only admins pass (the message says what they can't do);
 * with `permission`, only people with that permission (packages/core permissions-catalog.ts).
 */
export function requireModuleAccess(a: Pick<SubAccountAccess, "level" | "modules" | "features" | "permissions">, key: string, opts: { admin?: string; permission?: { key: string; message: string } } = {}) {
  const label = MODULES.find((m) => m.key === key)?.label ?? key;
  if (a.features?.[key] === "locked") throw new UserFacingError(`${label} isn't included in this client account's plan.`);
  if (!visibleModules(a.level, a.modules ?? []).some((m) => m.key === key)) throw new UserFacingError(`${label} isn't turned on for you in this client account.`);
  if (opts.permission && a.level !== "platform_admin" && !a.permissions.includes(opts.permission.key)) throw new UserFacingError(opts.permission.message);
  if (opts.admin && !canManage(a.level)) throw new UserFacingError(opts.admin);
}
