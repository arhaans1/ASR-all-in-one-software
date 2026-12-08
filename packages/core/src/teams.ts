import { profiles, teamMembers, teams, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Teams inside a client account (docs/HIERARCHY.md "Teams"). A person whose data scope is "team" sees the records
 * whose people (owner, assignees) include anyone on one of their teams. People who can change the account's team
 * (`users.manage_users`) set them up; only people who work in the account (its own team or the agency's) can be on
 * one, which the database checks too (`app.can_host_for`).
 */

export const TEAMS_MAX = 50;
export const TEAM_MEMBERS_MAX = 200;

export type AccountTeam = { id: string; name: string; members: { userId: string; name: string; email: string | null }[] };

const uuid = z.uuid();
export const teamInput = z.object({
  id: uuid.nullish(),
  name: z.string().trim().min(1, "Give the team a name.").max(80, "Team names can be up to 80 characters."),
  memberIds: z.array(uuid).max(TEAM_MEMBERS_MAX, `A team can have up to ${TEAM_MEMBERS_MAX} people.`).default([]),
});

/** The account's teams and who is on each (RLS: people who can see the team). */
export async function listTeams(tx: UserTx, subAccountId: string): Promise<AccountTeam[]> {
  const list = await tx.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.subAccountId, subAccountId)).orderBy(asc(teams.name));
  if (!list.length) return [];
  const members = await tx
    .select({ teamId: teamMembers.teamId, userId: teamMembers.userId, fullName: profiles.fullName, email: profiles.email })
    .from(teamMembers)
    .innerJoin(profiles, eq(profiles.id, teamMembers.userId))
    .where(and(eq(teamMembers.subAccountId, subAccountId), inArray(teamMembers.teamId, list.map((t) => t.id))))
    .orderBy(asc(profiles.fullName));
  return list.map((t) => ({
    ...t,
    members: members.filter((m) => m.teamId === t.id).map((m) => ({ userId: m.userId, name: m.fullName || m.email || "Unnamed", email: m.email })),
  }));
}

/** Creates a team or renames one, and sets exactly who is on it. Returns its id. */
export async function saveTeam(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: z.input<typeof teamInput>): Promise<string> {
  const data = teamInput.parse(input);
  const memberIds = [...new Set(data.memberIds)];
  try {
    if (memberIds.length) {
      const outsiders = await tx.execute<{ id: string }>(
        sql`select u.id from unnest(${sql`array[${sql.join(memberIds.map((id) => sql`${id}::uuid`), sql`, `)}]`}::uuid[]) as u(id) where not coalesce(app.can_host_for(${scope.subAccountId}::uuid, u.id), false)`,
      );
      if (outsiders.length) throw new UserFacingError("Only people who work in this account can be on its teams.");
    }
    let id = data.id ?? null;
    if (id) {
      const rows = await tx
        .update(teams)
        .set({ name: data.name })
        .where(and(eq(teams.subAccountId, scope.subAccountId), eq(teams.id, id)))
        .returning({ id: teams.id });
      if (!rows.length) throw new UserFacingError("That team no longer exists, or you can't change teams here.");
    } else {
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(teams).where(eq(teams.subAccountId, scope.subAccountId))) as [{ n: number }];
      if (n >= TEAMS_MAX) throw new UserFacingError(`An account can have up to ${TEAMS_MAX} teams.`);
      const [row] = await tx.insert(teams).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: data.name }).returning({ id: teams.id });
      id = row!.id;
    }
    await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.subAccountId, scope.subAccountId), eq(teamMembers.teamId, id), ...(memberIds.length ? [notInArray(teamMembers.userId, memberIds)] : [])));
    if (memberIds.length) {
      await tx
        .insert(teamMembers)
        .values(memberIds.map((userId) => ({ teamId: id!, agencyId: scope.agencyId, subAccountId: scope.subAccountId, userId })))
        .onConflictDoNothing();
    }
    return id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("There's already a team with that name.");
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can change this account's team can set up teams.");
    throw error;
  }
}

export async function deleteTeam(tx: UserTx, subAccountId: string, teamId: string): Promise<void> {
  if (!uuid.safeParse(teamId).success) throw new UserFacingError("That team no longer exists.");
  try {
    const rows = await tx.delete(teams).where(and(eq(teams.subAccountId, subAccountId), eq(teams.id, teamId))).returning({ id: teams.id });
    if (!rows.length) throw new UserFacingError("That team no longer exists, or you can't change teams here.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can change this account's team can set up teams.");
    throw error;
  }
}
