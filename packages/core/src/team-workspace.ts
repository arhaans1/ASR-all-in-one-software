/**
 * The agency team's workspace (ported from the old project-management app): personal task boards,
 * a team-only chat per client account, and quick notes per client. Runs as the signed-in person;
 * row-level security keeps boards private to their owner and the agency owners.
 */
import { profiles, projectPhases, projects, projectTasks, subAccounts, teamChatMessages, teamChatReads, teamNotes, teamTasks, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { descNullsLast } from "./sql-order";

export const TEAM_TASK_STATUSES = { todo: "To do", doing: "Doing", done: "Done" } as const;
export type TeamTaskStatus = keyof typeof TEAM_TASK_STATUSES;

type AgencyScope = { agencyId: string; userId: string };

const denied = (message: string) => (error: unknown) => {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  throw error;
};

// ── Boards ──────────────────────────────────────────────────────────────────────────────

export const teamTaskInput = z.object({
  title: z.string().trim().min(1, "Give the task a name").max(300),
  notes: z.string().trim().max(5000).default(""),
  dueOn: z.union([z.literal(""), z.iso.date()]).optional(),
  subAccountId: z.union([z.literal(""), z.uuid()]).optional(),
  status: z.enum(["todo", "doing", "done"]).default("todo"),
});

/** A person's board: their own tasks plus project tasks assigned to them (open ones). */
export async function getTeamBoard(tx: UserTx, agencyId: string, boardUserId: string) {
  const tasks = await tx
    .select({
      id: teamTasks.id,
      title: teamTasks.title,
      notes: teamTasks.notes,
      status: teamTasks.status,
      position: teamTasks.position,
      dueOn: teamTasks.dueOn,
      subAccountId: teamTasks.subAccountId,
      clientName: subAccounts.name,
      createdBy: teamTasks.createdBy,
      createdByName: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = team_tasks.created_by)`,
      completedAt: teamTasks.completedAt,
      createdAt: teamTasks.createdAt,
    })
    .from(teamTasks)
    .leftJoin(subAccounts, eq(subAccounts.id, teamTasks.subAccountId))
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.boardUserId, boardUserId)))
    .orderBy(asc(teamTasks.position), desc(teamTasks.createdAt));

  const projectWork = await tx
    .select({
      id: projectTasks.id,
      name: projectTasks.name,
      projectId: projectTasks.projectId,
      projectName: projects.name,
      phaseName: projectPhases.name,
      subAccountId: projectTasks.subAccountId,
      clientName: subAccounts.name,
    })
    .from(projectTasks)
    .innerJoin(projects, eq(projects.id, projectTasks.projectId))
    .innerJoin(projectPhases, eq(projectPhases.id, projectTasks.phaseId))
    .innerJoin(subAccounts, eq(subAccounts.id, projectTasks.subAccountId))
    .where(and(eq(projectTasks.agencyId, agencyId), eq(projectTasks.assigneeId, boardUserId), eq(projectTasks.done, false), isNull(subAccounts.deletedAt)))
    .orderBy(asc(projects.name), asc(projectTasks.position))
    .catch(() => []);

  return { tasks, projectWork };
}
export type TeamBoard = Awaited<ReturnType<typeof getTeamBoard>>;

/** Adds a task to your own board, or hands it to a colleague's board. */
export async function createTeamTask(tx: UserTx, scope: AgencyScope, boardUserId: string, input: z.input<typeof teamTaskInput>) {
  const d = teamTaskInput.parse(input);
  // No RETURNING: you may put a task on a colleague's board without being able to read it.
  await tx
    .insert(teamTasks)
    .values({
      agencyId: scope.agencyId,
      boardUserId,
      title: d.title,
      notes: d.notes,
      status: d.status,
      dueOn: d.dueOn || null,
      subAccountId: d.subAccountId || null,
      createdBy: scope.userId,
      position: -Math.floor(Date.now() / 1000), // newest at the top
    })
    .catch(denied("You can only add tasks for people in your agency."));
}

export async function updateTeamTask(tx: UserTx, agencyId: string, id: string, input: z.input<typeof teamTaskInput>) {
  const d = teamTaskInput.parse(input);
  const rows = await tx
    .update(teamTasks)
    .set({ title: d.title, notes: d.notes, status: d.status, dueOn: d.dueOn || null, subAccountId: d.subAccountId || null, completedAt: d.status === "done" ? sql`coalesce(${teamTasks.completedAt}, now())` : null })
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)))
    .returning({ id: teamTasks.id });
  if (!rows.length) throw new UserFacingError("That task isn't on a board you can change.");
}

/** Drag and drop: a task's column and order. */
export async function moveTeamTask(tx: UserTx, agencyId: string, id: string, status: TeamTaskStatus, position: number) {
  const s = z.enum(["todo", "doing", "done"]).parse(status);
  const rows = await tx
    .update(teamTasks)
    .set({ status: s, position: Math.round(position), completedAt: s === "done" ? sql`coalesce(${teamTasks.completedAt}, now())` : null })
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)))
    .returning({ id: teamTasks.id });
  if (!rows.length) throw new UserFacingError("That task isn't on a board you can change.");
}

/** Moves a task to a colleague's board (it leaves yours). */
export async function handTeamTask(tx: UserTx, agencyId: string, id: string, toUserId: string) {
  void agencyId;
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app.hand_team_task(${id}::uuid, ${toUserId}::uuid) as ok`).catch(denied("That person isn't in your agency."));
  if (!r?.ok) throw new UserFacingError("That task isn't on a board you can change.");
}

export async function deleteTeamTask(tx: UserTx, agencyId: string, id: string) {
  const rows = await tx.delete(teamTasks).where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id))).returning({ id: teamTasks.id });
  if (!rows.length) throw new UserFacingError("That task isn't on a board you can change.");
}

// ── Team chat per client account ────────────────────────────────────────────────────────

/** The agency's client accounts with their latest team message and your unread count. */
export async function listTeamChats(tx: UserTx, agencyId: string, userId: string) {
  return tx
    .select({
      subAccountId: subAccounts.id,
      name: subAccounts.name,
      lastMessage: sql<string | null>`(select m.body from ${teamChatMessages} m where m.sub_account_id = sub_accounts.id order by m.created_at desc limit 1)`,
      lastAt: sql<Date | null>`(select max(m.created_at) from ${teamChatMessages} m where m.sub_account_id = sub_accounts.id)`,
      unread: sql<number>`(select count(*)::int from ${teamChatMessages} m where m.sub_account_id = sub_accounts.id and m.author_user_id is distinct from ${userId}::uuid
        and m.created_at > coalesce((select r.last_read_at from ${teamChatReads} r where r.user_id = ${userId}::uuid and r.sub_account_id = sub_accounts.id), '-infinity'))`,
    })
    .from(subAccounts)
    .where(and(eq(subAccounts.agencyId, agencyId), isNull(subAccounts.deletedAt))) // not archived ones
    .orderBy(sql`(select max(m.created_at) from team_chat_messages m where m.sub_account_id = sub_accounts.id) desc nulls last`, asc(subAccounts.name));
}

export async function getTeamChat(tx: UserTx, subAccountId: string, limit = 200) {
  const rows = await tx
    .select({
      id: teamChatMessages.id,
      body: teamChatMessages.body,
      createdAt: teamChatMessages.createdAt,
      authorUserId: teamChatMessages.authorUserId,
      author: sql<string>`coalesce(nullif(${profiles.fullName}, ''), ${profiles.email}, 'Someone')`,
    })
    .from(teamChatMessages)
    .leftJoin(profiles, eq(profiles.id, teamChatMessages.authorUserId))
    .where(eq(teamChatMessages.subAccountId, subAccountId))
    .orderBy(desc(teamChatMessages.createdAt))
    .limit(Math.min(limit, 500));
  return rows.reverse();
}

export async function postTeamChat(tx: UserTx, scope: AgencyScope & { subAccountId: string }, body: string) {
  const text = z.string().trim().min(1, "Write a message").max(5000).parse(body);
  await tx
    .insert(teamChatMessages)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, authorUserId: scope.userId, body: text })
    .catch(denied("Only your agency's team can use this chat."));
  await markTeamChatRead(tx, scope.userId, scope.subAccountId);
}

export async function markTeamChatRead(tx: UserTx, userId: string, subAccountId: string) {
  await tx
    .insert(teamChatReads)
    .values({ userId, subAccountId, lastReadAt: new Date() })
    .onConflictDoUpdate({ target: [teamChatReads.userId, teamChatReads.subAccountId], set: { lastReadAt: new Date() } });
}

/** Unread team messages across the agency (for the menu badge). */
export async function teamChatUnread(tx: UserTx, agencyId: string, userId: string) {
  const [r] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from ${teamChatMessages} m
    where m.agency_id = ${agencyId}::uuid and m.author_user_id is distinct from ${userId}::uuid
      and m.created_at > coalesce((select r.last_read_at from ${teamChatReads} r where r.user_id = ${userId}::uuid and r.sub_account_id = m.sub_account_id), '-infinity')`);
  return r?.n ?? 0;
}

// ── Quick notes per client account ──────────────────────────────────────────────────────

export async function listTeamNotes(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: teamNotes.id,
      title: teamNotes.title,
      content: teamNotes.content,
      updatedAt: teamNotes.updatedAt,
      updatedBy: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = team_notes.updated_by)`,
    })
    .from(teamNotes)
    .where(eq(teamNotes.subAccountId, subAccountId))
    .orderBy(descNullsLast(teamNotes.updatedAt));
}

export async function createTeamNote(tx: UserTx, scope: AgencyScope & { subAccountId: string }) {
  const [row] = await tx
    .insert(teamNotes)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, updatedBy: scope.userId })
    .returning({ id: teamNotes.id })
    .catch(denied("Only your agency's team can keep notes here."));
  return row!.id;
}

export const teamNoteInput = z.object({ title: z.string().trim().max(200).default(""), content: z.string().max(50_000).default("") });

export async function saveTeamNote(tx: UserTx, userId: string, subAccountId: string, id: string, input: z.input<typeof teamNoteInput>) {
  const d = teamNoteInput.parse(input);
  const rows = await tx
    .update(teamNotes)
    .set({ title: d.title || "Untitled note", content: d.content, updatedBy: userId })
    .where(and(eq(teamNotes.subAccountId, subAccountId), eq(teamNotes.id, id)))
    .returning({ id: teamNotes.id });
  if (!rows.length) throw new UserFacingError("That note isn't here any more.");
}

export async function deleteTeamNote(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(teamNotes).where(and(eq(teamNotes.subAccountId, subAccountId), eq(teamNotes.id, id)));
}
