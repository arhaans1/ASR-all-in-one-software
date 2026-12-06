import "server-only";
import { canManage, MODULES, UserFacingError, visibleModules, type SubAccountAccess } from "@asr/core";

/**
 * The same check the app's pages make (requireModule): the module is in the client account's plan
 * and turned on for this person; with `admin`, only admins pass (the message says what they can't do).
 */
export function requireModuleAccess(a: Pick<SubAccountAccess, "level" | "modules" | "features">, key: string, opts: { admin?: string } = {}) {
  const label = MODULES.find((m) => m.key === key)?.label ?? key;
  if (a.features?.[key] === "locked") throw new UserFacingError(`${label} isn't included in this client account's plan.`);
  if (!visibleModules(a.level, a.modules ?? []).some((m) => m.key === key)) throw new UserFacingError(`${label} isn't turned on for you in this client account.`);
  if (opts.admin && !canManage(a.level)) throw new UserFacingError(opts.admin);
}
