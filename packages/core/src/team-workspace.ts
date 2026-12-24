/**
 * The agency team's workspace (ported from the old project-management app): personal task boards,
 * a team-only chat per client account, and quick notes per client. Runs as the signed-in person;
 * row-level security keeps boards private to their owner and the agency owners.
 */
import { profiles, projectPhases, projects, projectTasks, subAccounts, teamChatMessages, teamChatReads, teamNotes, teamTasks, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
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

/** Done cards stay in the Done column this many days after they're done, then move to "Previous done". */
export const DONE_DAYS = 10;

/** Cards on the board, and the ones in "Previous done" (done more than DONE_DAYS ago, or archived by hand). */
const onBoard = sql`(team_tasks.status <> 'done' or (team_tasks.archived_at is null and team_tasks.completed_at > now() - make_interval(days => ${DONE_DAYS})))`;
const previousDone = sql`(team_tasks.status = 'done' and (team_tasks.archived_at is not null or team_tasks.completed_at is null or team_tasks.completed_at <= now() - make_interval(days => ${DONE_DAYS})))`;

const cardColumns = {
  id: teamTasks.id,
  boardUserId: teamTasks.boardUserId,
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
  archivedAt: teamTasks.archivedAt,
  createdAt: teamTasks.createdAt,
  /** A project task's card: its project and phase (shown only to people who can read the project). */
  projectTaskId: teamTasks.projectTaskId,
  projectId: projectTasks.projectId,
  projectName: projects.name,
  phaseName: projectPhases.name,
};

function cardQuery(tx: UserTx) {
  return tx
    .select(cardColumns)
    .from(teamTasks)
    .leftJoin(subAccounts, eq(subAccounts.id, teamTasks.subAccountId))
    .leftJoin(projectTasks, eq(projectTasks.id, teamTasks.projectTaskId))
    .leftJoin(projects, eq(projects.id, projectTasks.projectId))
    .leftJoin(projectPhases, eq(projectPhases.id, projectTasks.phaseId));
}

/**
 * A person's board: their own to-dos, tasks colleagues handed them, and the project tasks assigned to them (each one a
 * card, kept in step with the project by the database). Done shows the last DONE_DAYS days; older and archived ones
 * are in "Previous done" (listPreviousDone), with their count here.
 */
export async function getTeamBoard(tx: UserTx, agencyId: string, boardUserId: string) {
  const mine = and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.boardUserId, boardUserId));
  const tasks = await cardQuery(tx).where(and(mine, onBoard)).orderBy(asc(teamTasks.position), desc(teamTasks.createdAt));
  const [prev] = await tx.select({ n: sql<number>`count(*)::int` }).from(teamTasks).where(and(mine, previousDone));
  return { tasks, previousDone: prev?.n ?? 0 };
}
export type TeamBoard = Awaited<ReturnType<typeof getTeamBoard>>;
export type TeamCard = TeamBoard["tasks"][number];

/** One card you can see (on the board or in "Previous done"), or null. */
export async function getTeamCard(tx: UserTx, agencyId: string, id: string) {
  const [card] = await cardQuery(tx).where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)));
  return card ?? null;
}

/** "Previous done": done cards no longer on the board, newest first, a page at a time. */
export async function listPreviousDone(tx: UserTx, agencyId: string, boardUserId: string, opts: { offset?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const rows = await cardQuery(tx)
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.boardUserId, boardUserId), previousDone))
    .orderBy(sql`team_tasks.completed_at desc nulls last`, desc(teamTasks.createdAt))
    .limit(limit + 1)
    .offset(Math.max(opts.offset ?? 0, 0));
  return { items: rows.slice(0, limit), hasMore: rows.length > limit };
}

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
      completedAt: d.status === "done" ? new Date() : null,
      position: -Math.floor(Date.now() / 1000), // newest at the top
    })
    .catch(denied("You can only add tasks for people in your agency."));
}

const notOnYourBoard = () => new UserFacingError("That task isn't on a board you can change.");

async function cardOf(tx: UserTx, agencyId: string, id: string) {
  const [card] = await tx
    .select({ status: teamTasks.status, projectTaskId: teamTasks.projectTaskId })
    .from(teamTasks)
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)));
  if (!card) throw notOnYourBoard();
  return card;
}

/**
 * A project task's card going into Done ticks the task; coming out of Done unticks it (app.board_set_project_task:
 * the assignee, or someone who can change the project). The task's own rules still apply (one waiting for another).
 */
async function syncProjectTask(tx: UserTx, id: string, card: { status: string; projectTaskId: string | null }, to: TeamTaskStatus) {
  if (!card.projectTaskId || (card.status === "done") === (to === "done")) return;
  await tx.execute(sql`select app.board_set_project_task(${id}::uuid, ${to === "done"})`).catch((error: unknown) => {
    if (hasPgCode(error, "22023")) {
      const message = String((error as { cause?: { message?: string } }).cause?.message ?? "");
      throw new UserFacingError(message ? `${message.charAt(0).toUpperCase()}${message.slice(1)}.` : "This task waits for another one.");
    }
    if (isPermissionDenied(error)) throw new UserFacingError("You can't tick this project task.");
    if (hasPgCode(error, "P0002")) throw notOnYourBoard();
    throw error;
  });
}

/** Edits a card. A project task's card keeps the task's name and client (change those on the project). */
export async function updateTeamTask(tx: UserTx, agencyId: string, id: string, input: z.input<typeof teamTaskInput>) {
  const d = teamTaskInput.parse(input);
  const card = await cardOf(tx, agencyId, id);
  await syncProjectTask(tx, id, card, d.status);
  const linked = card.projectTaskId ? {} : { title: d.title, subAccountId: d.subAccountId || null };
  const rows = await tx
    .update(teamTasks)
    .set({
      ...linked,
      notes: d.notes,
      status: d.status,
      dueOn: d.dueOn || null,
      completedAt: d.status === "done" ? sql`coalesce(${teamTasks.completedAt}, now())` : null,
      archivedAt: d.status === "done" ? sql`${teamTasks.archivedAt}` : null,
    })
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)))
    .returning({ id: teamTasks.id });
  if (!rows.length) throw notOnYourBoard();
}

/** Drag and drop: a task's column and order. A project task's card ticks or unticks the task across Done. */
export async function moveTeamTask(tx: UserTx, agencyId: string, id: string, status: TeamTaskStatus, position: number) {
  const s = z.enum(["todo", "doing", "done"]).parse(status);
  const card = await cardOf(tx, agencyId, id);
  await syncProjectTask(tx, id, card, s);
  const rows = await tx
    .update(teamTasks)
    .set({ status: s, position: Math.round(position), completedAt: s === "done" ? sql`coalesce(${teamTasks.completedAt}, now())` : null, archivedAt: null })
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id)))
    .returning({ id: teamTasks.id });
  if (!rows.length) throw notOnYourBoard();
}

/** Moves a task to a colleague's board (it leaves yours). A project task's card reassigns the task. */
export async function handTeamTask(tx: UserTx, agencyId: string, id: string, toUserId: string) {
  void agencyId;
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app.hand_team_task(${id}::uuid, ${toUserId}::uuid) as ok`).catch(denied("That person isn't in your agency."));
  if (!r?.ok) throw notOnYourBoard();
}

/** Deletes a card. A project task's open card isn't deleted: unassign it (unassignTeamTask) or tick it. */
export async function deleteTeamTask(tx: UserTx, agencyId: string, id: string) {
  const card = await cardOf(tx, agencyId, id);
  if (card.projectTaskId && card.status !== "done") throw new UserFacingError("This is a project task assigned to you: unassign it instead, or move it to Done.");
  const rows = await tx.delete(teamTasks).where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.id, id))).returning({ id: teamTasks.id });
  if (!rows.length) throw notOnYourBoard();
}

/** "Unassign me": the project task goes back to unassigned on its project, and its card leaves the board. */
export async function unassignTeamTask(tx: UserTx, agencyId: string, id: string) {
  const card = await cardOf(tx, agencyId, id);
  if (!card.projectTaskId) throw new UserFacingError("That card isn't a project task.");
  await tx.execute(sql`select app.board_unassign_project_task(${id}::uuid)`).catch((error: unknown) => {
    if (hasPgCode(error, "P0002")) throw notOnYourBoard();
    throw error;
  });
}

/**
 * Archive: clears done cards off the Done column into "Previous done" (all of a board's done cards, or these ones).
 * Returns how many moved.
 */
export async function archiveTeamTasks(tx: UserTx, agencyId: string, boardUserId: string, ids?: string[]) {
  const which = ids?.length ? inArray(teamTasks.id, z.array(z.uuid()).max(500).parse(ids)) : undefined;
  const rows = await tx
    .update(teamTasks)
    .set({ archivedAt: new Date() })
    .where(and(eq(teamTasks.agencyId, agencyId), eq(teamTasks.boardUserId, boardUserId), eq(teamTasks.status, "done"), isNull(teamTasks.archivedAt), onBoard, which))
    .returning({ id: teamTasks.id });
  return rows.length;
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

const noteAuthor = sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = team_notes.updated_by)`;

export async function listTeamNotes(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: teamNotes.id,
      title: teamNotes.title,
      content: teamNotes.content,
      createdAt: teamNotes.createdAt,
      updatedAt: teamNotes.updatedAt,
      updatedBy: noteAuthor,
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

/** What a save came back with: the note's new time, or the note as a colleague saved it since you opened it. */
export type NoteSaved = { saved: true; updatedAt: Date; updatedBy: string | null } | { saved: false; current: { title: string; content: string; updatedAt: Date; updatedBy: string | null } };

/**
 * Saves a note. `base`: the time of the version it was written on (the notes editor saves by itself): when a colleague
 * saved in between, nothing is written and their version comes back, so neither text is lost. Without it, it's saved.
 */
export async function saveTeamNote(tx: UserTx, userId: string, subAccountId: string, id: string, input: z.input<typeof teamNoteInput>, base?: string | Date | null): Promise<NoteSaved> {
  const d = teamNoteInput.parse(input);
  const one = and(eq(teamNotes.subAccountId, subAccountId), eq(teamNotes.id, id));
  const rows = await tx
    .update(teamNotes)
    .set({ title: d.title || "Untitled note", content: d.content, updatedBy: userId })
    .where(and(one, base ? sql`date_trunc('milliseconds', ${teamNotes.updatedAt}) = ${new Date(base).toISOString()}::timestamptz` : undefined))
    .returning({ updatedAt: teamNotes.updatedAt, updatedBy: noteAuthor });
  if (rows[0]) return { saved: true, ...rows[0] };
  const current = base ? (await listTeamNotes(tx, subAccountId)).find((n) => n.id === id) : null;
  if (!current) throw new UserFacingError("That note isn't here any more.");
  return { saved: false, current };
}

export async function deleteTeamNote(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(teamNotes).where(and(eq(teamNotes.subAccountId, subAccountId), eq(teamNotes.id, id)));
}
