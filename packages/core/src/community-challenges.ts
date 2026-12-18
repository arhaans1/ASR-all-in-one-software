import { communityChallengeMembers, communityChallenges, communityChallengeTasks, contacts, type UserTx } from "@asr/db";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { engagementDenied, portalIdOf, type EngagementScope } from "./community-points";
import { UserFacingError } from "./errors";

// Challenges (docs/COMMUNITY.md "Challenges"): a set of daily tasks members tick off over some days, for points.
// Members see each other's progress as counts only; notes are off unless the team turns them on.

export const CHALLENGE_STATUSES = ["draft", "published", "archived"] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

const challengeInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, "Name the challenge").max(120, "Keep the name under 120 characters"),
  description: z.string().trim().max(5000, "Keep the description under 5,000 characters").optional().nullable(),
  coverUrl: z.union([z.string().trim().max(1000).regex(/^https:\/\/[^\s"<>]+$/, "Use an https:// image link"), z.literal(""), z.null()]).optional(),
  status: z.enum(CHALLENGE_STATUSES).optional(),
  /** The first day, "YYYY-MM-DD" on the account's clock. */
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the first day"),
  days: z.coerce.number().int().min(1, "At least 1 day").max(365, "At most 365 days"),
  /** Let members add a short note when they tick a task (off by default). */
  allowNotes: z.boolean().optional(),
});
export type ChallengeInput = z.input<typeof challengeInput>;

const taskInput = z.object({
  id: z.uuid().optional(),
  day: z.coerce.number().int().min(1).max(365),
  title: z.string().trim().min(1, "Name the task").max(200, "Keep task names under 200 characters"),
  description: z.string().trim().max(2000, "Keep the task under 2,000 characters").optional().nullable(),
});
export type ChallengeTaskInput = z.input<typeof taskInput>;

export type ChallengeRow = typeof communityChallenges.$inferSelect & { tasks: number; participants: number; completed: number };

export async function listChallenges(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<ChallengeRow[]> {
  // The outer row by its table's name: in a one-table select Drizzle writes a column as a bare "id", which the
  // subquery's own table (it has an id too) answers, so every count was 0.
  const rows = await tx
    .select({
      c: communityChallenges,
      tasks: sql<number>`(select count(*) from public.community_challenge_tasks t where t.challenge_id = "community_challenges"."id")`.mapWith(Number),
      participants: sql<number>`(select count(*) from public.community_challenge_members m where m.challenge_id = "community_challenges"."id")`.mapWith(Number),
      completed: sql<number>`(select count(*) from public.community_challenge_members m where m.challenge_id = "community_challenges"."id" and m.completed_at is not null)`.mapWith(Number),
    })
    .from(communityChallenges)
    .where(and(eq(communityChallenges.subAccountId, subAccountId), eq(communityChallenges.portalId, portalId)))
    .orderBy(desc(communityChallenges.startsOn), desc(communityChallenges.createdAt));
  return rows.map((r) => ({ ...r.c, tasks: r.tasks, participants: r.participants, completed: r.completed }));
}

export async function getChallenge(tx: UserTx, subAccountId: string, challengeId: string) {
  const [c] = await tx.select().from(communityChallenges).where(and(eq(communityChallenges.id, challengeId), eq(communityChallenges.subAccountId, subAccountId)));
  if (!c) return null;
  const tasks = await tx
    .select()
    .from(communityChallengeTasks)
    .where(eq(communityChallengeTasks.challengeId, challengeId))
    .orderBy(asc(communityChallengeTasks.day), asc(communityChallengeTasks.position), asc(communityChallengeTasks.createdAt));
  return { ...c, taskList: tasks };
}

/** Adds or changes a challenge. Publishing needs at least one task, each on a day the challenge has. */
export async function saveChallenge(tx: UserTx, scope: EngagementScope, input: ChallengeInput) {
  const v = challengeInput.parse(input);
  if (v.status === "published") {
    const tasks = v.id ? await tx.select({ day: communityChallengeTasks.day }).from(communityChallengeTasks).where(eq(communityChallengeTasks.challengeId, v.id)) : [];
    if (!tasks.length) throw new UserFacingError("Add at least one task before publishing.");
    if (tasks.some((t) => t.day > v.days)) throw new UserFacingError(`Some tasks fall after day ${v.days}. Move them or make the challenge longer.`);
  }
  const values = {
    title: v.title,
    description: v.description || null,
    ...(v.coverUrl === undefined ? {} : { coverUrl: v.coverUrl || null }),
    ...(v.status === undefined ? {} : { status: v.status }),
    startsOn: v.startsOn,
    days: v.days,
    ...(v.allowNotes === undefined ? {} : { allowNotes: v.allowNotes }),
  };
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityChallenges)
        .set(values)
        .where(and(eq(communityChallenges.id, v.id), eq(communityChallenges.subAccountId, scope.subAccountId)))
        .returning({ id: communityChallenges.id });
      if (!row) throw new UserFacingError("That challenge is gone.");
      return row.id;
    }
    const [row] = await tx
      .insert(communityChallenges)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: portalIdOf(scope), createdBy: scope.userId, ...values })
      .returning({ id: communityChallenges.id });
    return row!.id;
  } catch (error) {
    engagementDenied(error);
  }
}

export async function setChallengeStatus(tx: UserTx, scope: EngagementScope, challengeId: string, status: ChallengeStatus) {
  const c = await getChallenge(tx, scope.subAccountId, challengeId);
  if (!c) throw new UserFacingError("That challenge is gone.");
  return saveChallenge(tx, scope, { id: c.id, title: c.title, description: c.description, startsOn: c.startsOn, days: c.days, status });
}

/** Deletes a challenge with its tasks, members and ticks. Points members earned from it are kept. */
export async function deleteChallenge(tx: UserTx, subAccountId: string, challengeId: string) {
  try {
    const rows = await tx.delete(communityChallenges).where(and(eq(communityChallenges.id, challengeId), eq(communityChallenges.subAccountId, subAccountId))).returning({ id: communityChallenges.id });
    if (!rows.length) throw new UserFacingError("That challenge is gone, or you need \"Moderate the community\".");
  } catch (error) {
    engagementDenied(error);
  }
}

/**
 * Replaces a challenge's tasks: ones with an id are changed (their ticks stay), new ones added, the rest removed (with
 * their ticks). Each task falls on a day of the challenge.
 */
export async function setChallengeTasks(tx: UserTx, scope: EngagementScope, challengeId: string, input: ChallengeTaskInput[]) {
  const list = z.array(taskInput).max(500, "At most 500 tasks").parse(input);
  const c = await getChallenge(tx, scope.subAccountId, challengeId);
  if (!c) throw new UserFacingError("That challenge is gone.");
  const late = list.find((t) => t.day > c.days);
  if (late) throw new UserFacingError(`"${late.title}" is on day ${late.day}, but the challenge has ${c.days} days.`);
  if (c.status === "published" && !list.length) throw new UserFacingError("A published challenge needs at least one task.");
  const keep = new Set(list.filter((t) => t.id).map((t) => t.id!));
  try {
    for (const t of c.taskList) if (!keep.has(t.id)) await tx.delete(communityChallengeTasks).where(eq(communityChallengeTasks.id, t.id));
    let position = 0;
    for (const t of list) {
      const values = { day: t.day, title: t.title, description: t.description || null, position: position++ };
      if (t.id && c.taskList.some((x) => x.id === t.id)) {
        await tx.update(communityChallengeTasks).set(values).where(and(eq(communityChallengeTasks.id, t.id), eq(communityChallengeTasks.challengeId, challengeId)));
      } else {
        await tx.insert(communityChallengeTasks).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, challengeId, ...values });
      }
    }
  } catch (error) {
    engagementDenied(error);
  }
  return (await getChallenge(tx, scope.subAccountId, challengeId))!.taskList;
}

/** Everyone's progress in a challenge (the team sees names; notes only when the challenge allows them). */
export async function listChallengeProgress(tx: UserTx, subAccountId: string, challengeId: string) {
  const [{ tasks } = { tasks: 0 }] = await tx.select({ tasks: count() }).from(communityChallengeTasks).where(eq(communityChallengeTasks.challengeId, challengeId));
  const done = sql<number>`(select count(*) from public.community_challenge_checkins k where k.challenge_id = ${communityChallengeMembers.challengeId} and k.contact_id = ${communityChallengeMembers.contactId})`;
  const rows = await tx
    .select({
      contactId: communityChallengeMembers.contactId,
      joinedAt: communityChallengeMembers.createdAt,
      completedAt: communityChallengeMembers.completedAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      done: done.mapWith(Number),
    })
    .from(communityChallengeMembers)
    .innerJoin(contacts, eq(contacts.id, communityChallengeMembers.contactId))
    .where(and(eq(communityChallengeMembers.subAccountId, subAccountId), eq(communityChallengeMembers.challengeId, challengeId)))
    .orderBy(desc(done), asc(communityChallengeMembers.createdAt))
    .limit(5000);
  return { tasks: Number(tasks), members: rows };
}

// ── The portal (withService, after the signed student session) ───────────────────────────────────────────────────

export type ChallengeSummary = {
  id: string;
  title: string;
  description: string | null;
  cover_url: string | null;
  starts_on: string;
  days: number;
  ends_on: string;
  today: number;
  state: "upcoming" | "active" | "ended";
  tasks: number;
  participants: number;
  joined: boolean;
  done: number;
  completed_at: string | null;
  allow_notes: boolean;
};
export type ChallengeTask = { id: string; day: number; title: string; open: boolean; description: string | null; done: boolean; note: string | null };
export type ChallengePage = ChallengeSummary & {
  task_list: ChallengeTask[];
  progress: { name: string; done: number; me: boolean; completed: boolean }[];
};

export async function studentChallenges(tx: UserTx, subAccountId: string, contactId: string): Promise<ChallengeSummary[]> {
  const [r] = await tx.execute<{ r: ChallengeSummary[] | null }>(sql`select app.student_challenges(${subAccountId}, ${contactId}) as r`);
  return r?.r ?? [];
}

export async function studentChallenge(tx: UserTx, subAccountId: string, contactId: string, challengeId: string): Promise<ChallengePage | null> {
  const [r] = await tx.execute<{ r: ChallengePage | null }>(sql`select app.student_challenge(${subAccountId}, ${contactId}, ${challengeId}) as r`);
  return r?.r ?? null;
}

const REASONS: Record<string, string> = {
  not_found: "That challenge isn't available.",
  ended: "This challenge has ended.",
  not_yet: "That task opens on its day.",
};

export async function studentChallengeJoin(tx: UserTx, subAccountId: string, contactId: string, challengeId: string, join: boolean) {
  const [r] = await tx.execute<{ r: { ok: boolean; reason?: string; points?: number } }>(
    sql`select app.student_challenge_join(${subAccountId}, ${contactId}, ${challengeId}, ${join}) as r`,
  );
  if (!r?.r.ok) throw new UserFacingError(REASONS[r?.r.reason ?? ""] ?? "That didn't work. Try again.");
  return { points: r.r.points ?? 0 };
}

export async function studentChallengeCheck(tx: UserTx, subAccountId: string, contactId: string, challengeId: string, taskId: string, done: boolean, note?: string | null) {
  const [r] = await tx.execute<{ r: { ok: boolean; reason?: string; points?: number; completed?: boolean } }>(
    sql`select app.student_challenge_check(${subAccountId}, ${contactId}, ${challengeId}, ${taskId}, ${done}, ${note ? note.slice(0, 280) : null}) as r`,
  );
  if (!r?.r.ok) throw new UserFacingError(REASONS[r?.r.reason ?? ""] ?? "That didn't work. Try again.");
  return { points: r.r.points ?? 0, completed: !!r.r.completed };
}
