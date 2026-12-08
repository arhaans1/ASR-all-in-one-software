import "server-only";
import { deleteTeam, listTeams, saveTeam, TEAM_MEMBERS_MAX, UserFacingError } from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Teams inside a client account, for the "team" data scope (docs/HIERARCHY.md "Teams"), as on the Team page. Row-level
 * security decides: people with "See the team" read them, people who can change the team set them up, and only people
 * who work in the account can be on one.
 */
export function teamTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "list_teams",
    "The client account's teams and who is on each. Someone whose role's records setting (data_scope) is \"team\" sees the records of everyone on their teams.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => listTeams(tx, a.scope.subAccountId));
    },
    { readOnly: true },
  );

  tool(
    "save_team",
    "Create a team (name) or change one (team_id from list_teams): its name and, when member_ids is given, exactly who is on it " +
      "(user ids from list_account_people; [] empties it). Needs the right to change the account's team.",
    {
      ...subArg,
      team_id: z.uuid().optional(),
      name: z.string().trim().min(1).max(80).optional(),
      member_ids: z.array(z.uuid()).max(TEAM_MEMBERS_MAX).optional(),
    },
    async ({ sub_account_id, team_id, name, member_ids }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const current = team_id ? (await listTeams(tx, sub)).find((t) => t.id === team_id) : null;
        if (team_id && !current) throw new UserFacingError("No team with that id here. Use list_teams.");
        if (!current && !name) throw new UserFacingError("Give the new team a name.");
        const id = await saveTeam(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, {
          id: team_id ?? null,
          name: name ?? current!.name,
          memberIds: member_ids ?? current?.members.map((m) => m.userId) ?? [],
        });
        return (await listTeams(tx, sub)).find((t) => t.id === id) ?? { id };
      });
    },
  );

  tool(
    "delete_team",
    "Delete a team (team_id from list_teams). Nobody loses access to the account; people limited to team records stop seeing that team's records.",
    { ...subArg, team_id: z.uuid() },
    async ({ sub_account_id, team_id }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => deleteTeam(tx, a.scope.subAccountId, team_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
