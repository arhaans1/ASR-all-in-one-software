import "server-only";
import { copyMembershipPermissions, deleteRole, listSubAccountAccess, listSubAccountRoles, saveRole, setMembership, setMembershipOverride, UserFacingError } from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const scope = z.enum(["all", "team", "assigned"]);

/**
 * Changing roles and people's access in a client account (Team → Roles and a person's access), like the app: only this
 * account's own role templates are edited or deleted here (the agency's and the built-in ones are the agency's), and the
 * database functions (`app.save_role`, `app.delete_role`, `app.set_membership`, `app.set_membership_override`) check
 * that the person may do it and never hand out more than they hold.
 */
export function roleTools(tool: ToolFn, ctx: McpCtx) {
  /** This account's own role template with that id. */
  async function ownRole(agencyId: string, sub: string, roleId: string) {
    const roles = await ctx.as((tx) => listSubAccountRoles(tx, agencyId, sub));
    const role = roles.find((r) => r.id === roleId && r.level === "sub_account");
    if (!role) throw new UserFacingError("No role with that id in this client account (list_roles shows them).");
    if (role.place !== "account") throw new UserFacingError(`"${role.name}" is ${role.place === "system" ? "built in" : "one of the agency's roles"}; only this account's own roles can be changed here. Make one with create_role.`);
    return { role, roles };
  }

  tool(
    "update_role",
    "Change one of this client account's own roles (place \"account\" in list_roles; admins): its name, records setting (data_scope) and / or its full list of permission keys. Pass only what changes. It applies at once to everyone holding the role, and never gets keys you don't hold yourself.",
    { ...subArg, role_id: z.uuid(), name: z.string().min(1).max(60).optional(), data_scope: scope.nullable().optional(), permissions: z.array(z.string().max(80)).max(500).optional() },
    async ({ sub_account_id, role_id, name, data_scope, permissions }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const { role } = await ownRole(a.scope.agencyId, sub, role_id);
      const holders = await ctx.as((tx) =>
        saveRole(tx, role_id, { name: name ?? role.name, dataScope: data_scope === undefined ? role.dataScope : data_scope, permissions: permissions ?? role.permissions }),
      );
      const now = (await ctx.as((tx) => listSubAccountRoles(tx, a.scope.agencyId, sub))).find((r) => r.id === role_id);
      return { id: role_id, name: now?.name ?? role.name, dataScope: now?.dataScope ?? null, permissions: now?.permissions ?? [], holders };
    },
  );

  tool(
    "delete_role",
    "Delete one of this client account's own roles (admins). People holding it, and pending invitations with it, move to replacement_role_id (another role from list_roles), which is needed while anyone holds it. Ask the user first.",
    { ...subArg, role_id: z.uuid(), replacement_role_id: z.uuid().optional() },
    async ({ sub_account_id, role_id, replacement_role_id }) => {
      const a = await ctx.account(sub_account_id);
      const { role, roles } = await ownRole(a.scope.agencyId, a.scope.subAccountId, role_id);
      if (replacement_role_id) {
        if (replacement_role_id === role_id) throw new UserFacingError("Pick a different role to move its people to.");
        if (!roles.some((r) => r.id === replacement_role_id && r.level === "sub_account")) throw new UserFacingError("No replacement role with that id in this client account.");
      } else if (role.members > 0) {
        throw new UserFacingError(`${role.members} ${role.members === 1 ? "person holds" : "people hold"} "${role.name}". Pass replacement_role_id to move them to another role.`);
      }
      await ctx.as((tx) => deleteRole(tx, role_id, replacement_role_id ?? null));
      return { ok: true, moved: replacement_role_id ? role.members : 0 };
    },
    { destructive: true },
  );

  /** The person's membership in this account, if the signed-in person may change it. */
  async function membership(sub: string, userId: string) {
    const m = (await ctx.as((tx) => listSubAccountAccess(tx, sub))).find((x) => x.userId === userId);
    if (!m) throw new UserFacingError("That person isn't on this client account's team (list_team shows who is).");
    if (!m.canManage) throw new UserFacingError("You can't change this person's access.");
    return m;
  }
  const out = (m: Awaited<ReturnType<typeof listSubAccountAccess>>[number]) => ({
    userId: m.userId,
    name: m.name,
    role: { id: m.roleId, name: m.roleName },
    dataScope: m.dataScope,
    status: m.status,
    overrides: m.overrides,
  });

  tool(
    "set_team_member_access",
    "Change a team member's role (role_id from list_roles), records setting (data_scope: all, team or assigned) or status (suspended stops their access without removing them; active brings it back). Pass only what changes. Admins, for people ranked below them.",
    { ...subArg, user_id: z.uuid(), role_id: z.uuid().optional(), data_scope: scope.optional(), status: z.enum(["active", "suspended"]).optional() },
    async ({ sub_account_id, user_id, role_id, data_scope, status }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (user_id === a.scope.userId) throw new UserFacingError("You can't change your own access.");
      const m = await membership(sub, user_id);
      await ctx.as((tx) => setMembership(tx, m.membershipId, { roleId: role_id ?? m.roleId, dataScope: data_scope ?? m.dataScope, status: status ?? m.status }));
      return out(await membership(sub, user_id));
    },
  );

  tool(
    "set_team_member_permission",
    "Give one team member a permission key their role doesn't have (allow), take one away (deny), or go back to the role's (null). Keys as in list_roles, e.g. contacts.delete. Admins, never beyond what they hold.",
    { ...subArg, user_id: z.uuid(), permission_key: z.string().min(1).max(80), effect: z.enum(["allow", "deny"]).nullable() },
    async ({ sub_account_id, user_id, permission_key, effect }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (user_id === a.scope.userId) throw new UserFacingError("You can't change your own access.");
      const m = await membership(sub, user_id);
      await ctx.as((tx) => setMembershipOverride(tx, m.membershipId, permission_key, effect));
      return out(await membership(sub, user_id));
    },
  );

  tool(
    "copy_team_member_permissions",
    "Team › Copy permissions from: give a team member the same role, records setting and permission changes as another person on this client account's team. Admins, for people ranked below them, never beyond what they hold.",
    { ...subArg, from_user_id: z.uuid().describe("Whose permissions to copy"), to_user_id: z.uuid().describe("Who gets them") },
    async ({ sub_account_id, from_user_id, to_user_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (to_user_id === a.scope.userId) throw new UserFacingError("You can't change your own access.");
      if (from_user_id === to_user_id) throw new UserFacingError("Pick two different people.");
      const from = (await ctx.as((tx) => listSubAccountAccess(tx, sub))).find((x) => x.userId === from_user_id);
      if (!from) throw new UserFacingError("The person to copy from isn't on this client account's team (list_team shows who is).");
      const to = await membership(sub, to_user_id);
      await ctx.as((tx) => copyMembershipPermissions(tx, from.membershipId, to.membershipId));
      return out(await membership(sub, to_user_id));
    },
  );
}
