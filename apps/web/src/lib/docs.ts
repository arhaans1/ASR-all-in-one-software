import type { SubAccountAccess } from "@asr/core";

/** What a person may do with docs in a client account (the database's docs.* rules decide for real). */
export function docAccess(ctx: Pick<SubAccountAccess, "level" | "permissions">) {
  const all = ctx.level === "platform_admin";
  const has = (key: string) => all || ctx.permissions.includes(key);
  return { view: has("docs.view"), edit: has("docs.view") && has("docs.edit"), delete: has("docs.view") && has("docs.delete") };
}
