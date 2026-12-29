import { agencyMembers, projectNotes, projectPhases, projects, projectTasks, projectUpdateReads, profiles, subAccounts, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { safeHref } from "./page-schema";
import { summarizeProject } from "./project-progress";
import { syncIntakeSteps } from "./client-intake";
import { getAgencyFunnelType } from "./agency-funnel-types";
import { accountOnboardingSteps } from "./delivery";
import { onboardingPhase } from "./onboarding-steps";
import { FINISHED_PROJECT_STATUSES, isProjectStatus, normalizeFunnelKey, PROJECT_STATUSES, type AgencyFunnelType } from "./project-templates";

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** A task waiting for another (app.project_task_order) and similar checks: the database's own sentence. */
function orderRefusal(error: unknown): UserFacingError | null {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code !== "22023" || !cause.message) return null;
  return new UserFacingError(`${cause.message.charAt(0).toUpperCase()}${cause.message.slice(1)}.`);
}
const denied = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to change this project.");
  throw orderRefusal(error) ?? error;
};
const link = z.string().trim().max(1000).refine((v) => v === "" || safeHref(v)?.startsWith("https://"), "Use a full https:// link");
const orNull = (v: string) => (v === "" ? null : v);

export type ProjectTask = typeof projectTasks.$inferSelect;
export type ProjectPhase = typeof projectPhases.$inferSelect & { tasks: ProjectTask[] };

// ── Reading ─────────────────────────────────────────────────────────────────────────────

async function boardFor(tx: UserTx, projectIds: string[]) {
  if (projectIds.length === 0) return new Map<string, ProjectPhase[]>();
  const [phases, tasks] = await Promise.all([
    tx.select().from(projectPhases).where(inArray(projectPhases.projectId, projectIds)).orderBy(asc(projectPhases.position), asc(projectPhases.createdAt)),
    tx.select().from(projectTasks).where(inArray(projectTasks.projectId, projectIds)).orderBy(asc(projectTasks.position), asc(projectTasks.createdAt)),
  ]);
  const byProject = new Map<string, ProjectPhase[]>();
  for (const p of phases) {
    const list = byProject.get(p.projectId) ?? [];
    list.push({ ...p, tasks: tasks.filter((t) => t.phaseId === p.id) });
    byProject.set(p.projectId, list);
  }
  return byProject;
}

const projectColumns = {
  id: projects.id,
  agencyId: projects.agencyId,
  subAccountId: projects.subAccountId,
  subAccountName: subAccounts.name,
  name: projects.name,
  funnelType: projects.funnelType,
  status: projects.status,
  operatorId: projects.operatorId,
  operatorName: sql<string | null>`coalesce(${profiles.fullName}, ${profiles.email})`,
  driveFolderUrl: projects.driveFolderUrl,
  assetsFolderUrl: projects.assetsFolderUrl,
  startVideoUrl: projects.startVideoUrl,
  worksheetUrl: projects.worksheetUrl,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
};

/** Projects with their progress, for a client account or (agencyId) every account the user can see. */
export async function listProjects(tx: UserTx, where: { subAccountId: string } | { agencyId: string }, now = new Date()) {
  const rows = await tx
    .select(projectColumns)
    .from(projects)
    .innerJoin(subAccounts, eq(subAccounts.id, projects.subAccountId))
    .leftJoin(profiles, eq(profiles.id, projects.operatorId))
    // Across the agency: not the projects of archived client accounts (in the trash).
    .where("subAccountId" in where ? eq(projects.subAccountId, where.subAccountId) : and(eq(projects.agencyId, where.agencyId), isNull(subAccounts.deletedAt)))
    .orderBy(asc(subAccounts.name), asc(projects.createdAt));
  const boards = await boardFor(tx, rows.map((r) => r.id));
  return rows.map((r) => {
    const board = boards.get(r.id) ?? [];
    const s = summarizeProject(board, now);
    const current = s.phases.find((p) => p.status === "active" || p.status === "awaiting") ?? null;
    return {
      ...r,
      /** Locked for the client until onboarding is done (projectLocked): client logins get only lockedProjectView. */
      locked: s.hasOnboarding && !s.onboardingComplete,
      /** Team members with open tasks on this project (the agency page's assignee filter). */
      assigneeIds: [...new Set(board.flatMap((p) => p.tasks).filter((t) => !t.done && t.assigneeId).map((t) => t.assigneeId!))],
      progress: {
        percent: s.percent,
        done: s.done,
        total: s.total,
        stage: s.stage,
        currentPhase: current?.name ?? null,
        clientPending: s.clientPending.length,
        teamPending: s.teamPending.length,
        nextDue: s.nextDue,
        overdue: s.overdue,
      },
    };
  });
}

/** The client account a project belongs to, when the person can read it (RLS); null otherwise. */
export async function projectSubAccount(tx: UserTx, projectId: string): Promise<string | null> {
  const [row] = await tx.select({ subAccountId: projects.subAccountId }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return row?.subAccountId ?? null;
}

export async function getProject(tx: UserTx, subAccountId: string, projectId: string) {
  // Sent together (one round trip); the board and notes only count when the project is this account's.
  const [[row], boards, [notes]] = await Promise.all([
    tx
      .select(projectColumns)
      .from(projects)
      .innerJoin(subAccounts, eq(subAccounts.id, projects.subAccountId))
      .leftJoin(profiles, eq(profiles.id, projects.operatorId))
      .where(and(eq(projects.subAccountId, subAccountId), eq(projects.id, projectId))),
    boardFor(tx, [projectId]),
    // Team-only: hidden by row-level security from people without the projects module.
    tx.select({ notes: projectNotes.notes, links: projectNotes.links, updatedAt: projectNotes.updatedAt }).from(projectNotes).where(eq(projectNotes.projectId, projectId)),
  ]);
  if (!row) return null;
  return { ...row, phases: boards.get(projectId) ?? [], notes: notes ?? null };
}

// ── Archiving (the agency owner's only; docs/COMM-HUB.md "Archived clients") ─────────────

/** Whether the person archives projects and brings them back: the Agency owner role itself, nobody else. */
export async function canArchiveProjects(tx: UserTx, agencyId: string): Promise<boolean> {
  const [row] = await tx.execute<{ v: boolean }>(sql`select app.can_archive_projects(${agencyId}::uuid) as v`);
  return row?.v === true;
}

/** The database refuses these changes too (migration 1524); this says why. `to`: the status it's moving to. */
async function checkArchive(tx: UserTx, subAccountId: string, projectId: string, to?: string) {
  const [p] = await tx.select({ agencyId: projects.agencyId, status: projects.status }).from(projects).where(and(eq(projects.subAccountId, subAccountId), eq(projects.id, projectId)));
  if (!p) throw new UserFacingError("Project not found.");
  if (p.status !== "archived" && to !== "archived") return;
  if (await canArchiveProjects(tx, p.agencyId)) return;
  throw new UserFacingError(p.status === "archived" ? "This project is archived. Only the agency owner can change it or bring it back." : "Only the agency owner can archive a project.");
}

// ── Projects ────────────────────────────────────────────────────────────────────────────

export const projectInput = z.object({
  name: z.string().trim().min(1, "Name the project").max(200),
  status: z.enum(PROJECT_STATUSES.map((s) => s.value) as [string, ...string[]]),
  operatorId: z.string().uuid().nullable(),
  driveFolderUrl: link,
  assetsFolderUrl: link,
  startVideoUrl: link,
  worksheetUrl: link,
});
export type ProjectInput = z.infer<typeof projectInput>;

export async function createProject(tx: UserTx, scope: Scope, input: ProjectInput & { funnelType: string | null }) {
  const v = projectInput.parse(input);
  if (v.status === "archived" && !(await canArchiveProjects(tx, scope.agencyId))) throw new UserFacingError("Only the agency owner can archive a project.");
  const type = input.funnelType ? await getAgencyFunnelType(tx, scope.agencyId, input.funnelType) : null;
  if (input.funnelType && !type) throw new UserFacingError("That isn't one of the agency's funnel types.");
  const funnelType = type?.key ?? null;
  const [row] = await tx
    .insert(projects)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      name: v.name,
      status: v.status,
      funnelType,
      operatorId: v.operatorId,
      driveFolderUrl: orNull(v.driveFolderUrl),
      assetsFolderUrl: orNull(v.assetsFolderUrl),
      startVideoUrl: orNull(v.startVideoUrl),
      worksheetUrl: orNull(v.worksheetUrl),
      createdBy: scope.userId,
    })
    .returning({ id: projects.id })
    .catch(denied);
  await tx.insert(projectNotes).values({ projectId: row!.id, agencyId: scope.agencyId, subAccountId: scope.subAccountId });
  if (type) {
    await applyProjectTemplate(tx, scope, row!.id, type, false);
    // An account without a funnel type takes the one its first project was started from.
    if (!(await getFunnelType(tx, scope.subAccountId))) await setFunnelTypeIfAllowed(tx, scope.subAccountId, funnelType);
  }
  return row!.id;
}

// ── Funnel type and launching ──────────────────────────────────────────────────────────

/** The client account's funnel type key (docs/ONBOARDING-REVAMP.md), or null while the agency hasn't picked one. */
export async function getFunnelType(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [row] = await tx.select({ funnelType: subAccounts.funnelType }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  return normalizeFunnelKey(row?.funnelType);
}

const funnelError = (error: unknown): never => {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  if (code === "42501") throw new UserFacingError("You can't change this client's funnel type.");
  if (code === "P0002") throw new UserFacingError("Client account not found.");
  if (code === "22023") throw new UserFacingError("Pick one of the agency's funnel types.");
  throw error;
};

/**
 * Sets (or, with null, clears) the client account's funnel type: one of its agency's types (docs/ONBOARDING-REVAMP.md
 * §9). Needs projects.edit there (app.set_funnel_type, which checks the type too).
 */
export async function setFunnelType(tx: UserTx, subAccountId: string, type: string | null) {
  const value = type === null || type === "" ? null : normalizeFunnelKey(type);
  if (type && !value) throw new UserFacingError("Pick a funnel type.");
  await tx.execute(sql`select app.set_funnel_type(${subAccountId}::uuid, ${value}::text)`).catch(funnelError);
  return value;
}

/**
 * The funnel type picked when the account is created ("New client account", MCP create_client_account). Runs in a
 * savepoint: when the account's plan has no Projects (or the person can't edit projects there) it's skipped and the
 * account is still created. Returns the type saved, or null.
 */
export async function setFunnelTypeIfAllowed(tx: UserTx, subAccountId: string, type: string | null | undefined): Promise<string | null> {
  const value = normalizeFunnelKey(type);
  if (!value) return null;
  try {
    return await tx.transaction((sp) => setFunnelType(sp, subAccountId, value));
  } catch (error) {
    if (error instanceof UserFacingError || isPermissionDenied(error)) return null;
    throw error;
  }
}

/**
 * Launches the client's project from their funnel type: "<Type> Funnel" in Onboarding with the type's template,
 * managed by `operatorId`. The onboarding steps the intake already covers are ticked straight away.
 */
export async function launchProject(tx: UserTx, scope: Scope, opts: { funnelType?: string | null; operatorId?: string | null } = {}) {
  const current = await getFunnelType(tx, scope.subAccountId);
  const key = normalizeFunnelKey(opts.funnelType) ?? current;
  if (!key) throw new UserFacingError("Pick the client's funnel type first.");
  // The account's own type works even if the agency archived it since; a new pick must be one of the live types.
  const type = await getAgencyFunnelType(tx, scope.agencyId, key, { includeArchived: key === current });
  if (!type) throw new UserFacingError("Pick one of the agency's funnel types.");
  if (type.key !== current) await setFunnelType(tx, scope.subAccountId, type.key);
  const id = await createProjectFrom(tx, scope, type, opts.operatorId ?? null);
  await syncIntakeSteps(tx, scope.subAccountId);
  return id;
}

/**
 * Starts the client's project from their funnel type when the account has none yet (docs/ONBOARDING-REVAMP.md
 * "Project on creation"): right after a managed client account is created with a funnel type, and when a funnel type
 * is set later on an account without a project. Self-managed and internal accounts never get one. Runs in a savepoint:
 * when the person can't add projects there (no Projects module, or no projects.edit) it's skipped. Returns the new
 * project's id, or null.
 */
export async function launchProjectIfNone(tx: UserTx, scope: Scope, opts: { operatorId?: string | null } = {}): Promise<string | null> {
  const [account] = await tx
    .select({ management: subAccounts.management, kind: subAccounts.kind, funnelType: subAccounts.funnelType })
    .from(subAccounts)
    .where(eq(subAccounts.id, scope.subAccountId));
  if (!account || account.management !== "managed" || account.kind !== "client" || !normalizeFunnelKey(account.funnelType)) return null;
  const [existing] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.subAccountId, scope.subAccountId)).limit(1);
  if (existing) return null;
  try {
    return await tx.transaction((sp) => launchProject(sp, scope, { operatorId: opts.operatorId ?? scope.userId }));
  } catch (error) {
    if (error instanceof UserFacingError || isPermissionDenied(error)) return null;
    throw error;
  }
}

/** A project in Onboarding named after the funnel type, with its template. */
async function createProjectFrom(tx: UserTx, scope: Scope, type: AgencyFunnelType, operatorId: string | null) {
  const v = projectInput.parse({ name: type.projectName, status: "onboarding", operatorId, driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" });
  const [row] = await tx
    .insert(projects)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: v.name, status: v.status, funnelType: type.key, operatorId: v.operatorId, createdBy: scope.userId })
    .returning({ id: projects.id })
    .catch(denied);
  await tx.insert(projectNotes).values({ projectId: row!.id, agencyId: scope.agencyId, subAccountId: scope.subAccountId });
  await applyProjectTemplate(tx, scope, row!.id, type, false);
  return row!.id;
}

/**
 * Changes the client's funnel type. With `projectId`, the project is rebuilt from the new template: renamed (when it
 * still has its funnel name) and every phase but Client Onboarding replaced, so the client's onboarding ticks stay.
 */
export async function changeFunnelType(tx: UserTx, scope: Omit<Scope, "userId">, type: string, projectId?: string | null) {
  const value = await setFunnelType(tx, scope.subAccountId, type);
  if (!value || !projectId) return value;
  const [project] = await tx.select({ name: projects.name, funnelType: projects.funnelType }).from(projects).where(and(eq(projects.subAccountId, scope.subAccountId), eq(projects.id, projectId)));
  if (!project) throw new UserFacingError("Project not found.");
  const next = await getAgencyFunnelType(tx, scope.agencyId, value, { includeArchived: true });
  if (!next) throw new UserFacingError("Pick one of the agency's funnel types.");
  const oldName = project.funnelType ? ((await getAgencyFunnelType(tx, scope.agencyId, project.funnelType, { includeArchived: true }))?.projectName ?? null) : null;
  const keep = await tx
    .select({ id: projectPhases.id })
    .from(projectPhases)
    .innerJoin(projectTasks, eq(projectTasks.phaseId, projectPhases.id))
    .where(and(eq(projectPhases.projectId, projectId), eq(projectTasks.isOnboarding, true)));
  const keepIds = [...new Set(keep.map((k) => k.id))];
  await tx
    .delete(projectPhases)
    .where(and(eq(projectPhases.subAccountId, scope.subAccountId), eq(projectPhases.projectId, projectId), keepIds.length ? notInArray(projectPhases.id, keepIds) : undefined))
    .catch(denied);
  await applyProjectTemplate(tx, scope, projectId, next, false, { skipOnboarding: keepIds.length > 0 });
  if (!oldName || project.name === oldName) await tx.update(projects).set({ name: next.projectName }).where(eq(projects.id, projectId)).catch(denied);
  return value;
}

export async function updateProject(tx: UserTx, subAccountId: string, projectId: string, input: ProjectInput) {
  const v = projectInput.parse(input);
  await checkArchive(tx, subAccountId, projectId, v.status);
  const rows = await tx
    .update(projects)
    .set({
      name: v.name,
      status: v.status,
      operatorId: v.operatorId,
      driveFolderUrl: orNull(v.driveFolderUrl),
      assetsFolderUrl: orNull(v.assetsFolderUrl),
      startVideoUrl: orNull(v.startVideoUrl),
      worksheetUrl: orNull(v.worksheetUrl),
    })
    .where(and(eq(projects.subAccountId, subAccountId), eq(projects.id, projectId)))
    .returning({ id: projects.id })
    .catch(denied);
  if (rows.length === 0) throw new UserFacingError("Project not found.");
}

/** Moves a project to another status. To or from Archived is the agency owner's only. */
export async function setProjectStatus(tx: UserTx, subAccountId: string, projectId: string, status: string) {
  if (!isProjectStatus(status)) throw new UserFacingError("That isn't a project status.");
  await checkArchive(tx, subAccountId, projectId, status);
  const rows = await tx
    .update(projects)
    .set({ status })
    .where(and(eq(projects.subAccountId, subAccountId), eq(projects.id, projectId)))
    .returning({ id: projects.id })
    .catch(denied);
  if (rows.length === 0) throw new UserFacingError("Project not found.");
}

export async function deleteProject(tx: UserTx, subAccountId: string, projectId: string) {
  await checkArchive(tx, subAccountId, projectId);
  await tx.delete(projects).where(and(eq(projects.subAccountId, subAccountId), eq(projects.id, projectId))).catch(denied);
}

export async function saveProjectNotes(tx: UserTx, scope: Omit<Scope, "userId">, projectId: string, input: { notes: string; links: string }, base?: string | Date | null) {
  const v = z.object({ notes: z.string().max(50_000), links: z.string().max(5_000) }).parse(input);
  // `base` (the notes editor, which saves by itself): the version it was written on. Someone else's newer one is kept and comes back.
  const [current] = base ? await tx.select({ notes: projectNotes.notes, links: projectNotes.links, updatedAt: projectNotes.updatedAt }).from(projectNotes).where(eq(projectNotes.projectId, projectId)).for("update") : [];
  if (current && base && current.updatedAt.getTime() !== new Date(base).getTime()) return { saved: false as const, current };
  const [row] = await tx
    .insert(projectNotes)
    .values({ projectId, agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...v })
    .onConflictDoUpdate({ target: projectNotes.projectId, set: v })
    .returning({ updatedAt: projectNotes.updatedAt })
    .catch(denied);
  return { saved: true as const, updatedAt: row!.updatedAt };
}

/**
 * Lists a funnel type's phases and tasks on the project (after the account's Client Onboarding phase, unless
 * `skipOnboarding`); `replace` removes the current board first. `type`: the agency's funnel type or its key.
 */
export async function applyProjectTemplate(tx: UserTx, scope: Omit<Scope, "userId">, projectId: string, type: AgencyFunnelType | string, replace: boolean, opts: { skipOnboarding?: boolean } = {}) {
  const ft = typeof type === "string" ? await getAgencyFunnelType(tx, scope.agencyId, type) : type;
  if (!ft) throw new UserFacingError("That isn't one of the agency's funnel types.");
  // The account's onboarding checklist first (the agency's steps, or the built-in ones), unless kept from before.
  const onboarding = opts.skipOnboarding ? null : onboardingPhase(await accountOnboardingSteps(tx, scope.subAccountId));
  const template: {
    name: string;
    dueAfter?: string;
    dueDays?: number;
    tasks: { name: string; owner: string; isOnboarding?: boolean; isApproval?: boolean; taskKey?: string; startDays?: number; durationDays?: number; dependsOn?: string }[];
  }[] = onboarding ? [onboarding, ...ft.template] : ft.template;
  if (replace) await tx.delete(projectPhases).where(and(eq(projectPhases.subAccountId, scope.subAccountId), eq(projectPhases.projectId, projectId))).catch(denied);
  const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(projectPhases).where(eq(projectPhases.projectId, projectId))) as [{ n: number }];
  const phases = await tx
    .insert(projectPhases)
    .values(template.map((p, i) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, projectId, name: p.name, position: n + i, dueAfter: p.dueAfter ?? null, dueDays: p.dueDays ?? null })))
    .returning({ id: projectPhases.id, position: projectPhases.position })
    .catch(denied);
  const tasks = template.flatMap((p, i) => {
    const phase = phases.find((x) => x.position === n + i)!;
    return p.tasks.map((t, position) => ({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      projectId,
      phaseId: phase.id,
      name: t.name,
      position,
      owner: t.owner,
      isOnboarding: Boolean(t.isOnboarding),
      isApproval: Boolean(t.isApproval),
      taskKey: t.taskKey ?? null,
      startDays: t.startDays ?? null,
      durationDays: t.durationDays ?? null,
    }));
  });
  if (tasks.length) {
    const added = await tx.insert(projectTasks).values(tasks).returning({ id: projectTasks.id, phaseId: projectTasks.phaseId, position: projectTasks.position }).catch(denied);
    // "Depends on" (docs/ONBOARDING-REVAMP.md "Task timing and order"): the template names an earlier task of the
    // funnel type's own phases; each project task points at that task's copy (app.project_task_order checks it).
    const idOf = (phaseIndex: number, position: number) => {
      const phase = phases.find((x) => x.position === n + phaseIndex)!;
      return added.find((a) => a.phaseId === phase.id && a.position === position)?.id ?? null;
    };
    const byName = new Map<string, string>();
    for (const [i, p] of template.entries()) {
      if (onboarding && i === 0) continue;
      for (const [position, t] of p.tasks.entries()) {
        const id = idOf(i, position);
        const dep = t.dependsOn?.trim();
        if (id && dep && byName.has(dep)) await tx.update(projectTasks).set({ dependsOn: byName.get(dep)! }).where(eq(projectTasks.id, id)).catch(denied);
        if (id && !byName.has(t.name.trim())) byName.set(t.name.trim(), id);
      }
    }
  }
  await tx.update(projects).set({ funnelType: ft.key }).where(eq(projects.id, projectId)).catch(denied);
}

// ── The board: phases and tasks ─────────────────────────────────────────────────────────

const phaseInput = z
  .object({
    name: z.string().trim().min(1, "Name the phase").max(200),
    dueAfter: z.enum(["onboarding", "approval"]).nullable(),
    dueDays: z.number().int().min(0).max(90).nullable(),
  })
  .transform((v) => (v.dueAfter && v.dueDays !== null ? v : { ...v, dueAfter: null, dueDays: null }));

const taskInput = z.object({
  name: z.string().trim().min(1, "Name the task").max(300),
  owner: z.enum(["team", "client"]),
  isOnboarding: z.boolean(),
  isApproval: z.boolean(),
});

export const boardOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("addPhase"), name: z.string() }),
  z.object({ op: z.literal("updatePhase"), id: z.string().uuid(), name: z.string(), dueAfter: z.enum(["onboarding", "approval"]).nullable(), dueDays: z.number().nullable() }),
  z.object({ op: z.literal("deletePhase"), id: z.string().uuid() }),
  z.object({ op: z.literal("movePhase"), id: z.string().uuid(), direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ op: z.literal("addTask"), phaseId: z.string().uuid(), name: z.string(), owner: z.enum(["team", "client"]) }),
  z.object({ op: z.literal("updateTask"), id: z.string().uuid(), name: z.string(), owner: z.enum(["team", "client"]), isOnboarding: z.boolean(), isApproval: z.boolean() }),
  z.object({ op: z.literal("setDone"), id: z.string().uuid(), done: z.boolean() }),
  z.object({ op: z.literal("deleteTask"), id: z.string().uuid() }),
  z.object({ op: z.literal("moveTask"), id: z.string().uuid(), direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ op: z.literal("moveTaskToPhase"), id: z.string().uuid(), phaseId: z.string().uuid() }),
  /** Who on the agency team does a task (it shows on their board); null clears it. */
  z.object({ op: z.literal("assignTask"), id: z.string().uuid(), assigneeId: z.string().uuid().nullable() }),
]);
export type BoardOp = z.infer<typeof boardOp>;

/** Applies one change to a project's board (team side). */
export async function applyBoardOp(tx: UserTx, scope: Omit<Scope, "userId">, projectId: string, input: BoardOp) {
  const op = boardOp.parse(input);
  const sub = scope.subAccountId;
  const inProject = <T extends typeof projectPhases | typeof projectTasks>(table: T, id: string) => and(eq(table.subAccountId, sub), eq(table.projectId, projectId), eq(table.id, id));
  const next = async (table: typeof projectPhases | typeof projectTasks, where: ReturnType<typeof eq>) =>
    ((await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(table).where(where)) as [{ n: number }])[0].n;

  switch (op.op) {
    case "addPhase": {
      const name = z.string().trim().min(1, "Name the phase").max(200).parse(op.name);
      const position = await next(projectPhases, eq(projectPhases.projectId, projectId));
      const [row] = await tx.insert(projectPhases).values({ ...scope, projectId, name, position }).returning({ id: projectPhases.id }).catch(denied);
      return row!.id;
    }
    case "updatePhase": {
      const v = phaseInput.parse(op);
      await tx.update(projectPhases).set(v).where(inProject(projectPhases, op.id)).catch(denied);
      return op.id;
    }
    case "deletePhase":
      await tx.delete(projectPhases).where(inProject(projectPhases, op.id)).catch(denied);
      return op.id;
    case "movePhase": {
      const siblings = await tx.select({ id: projectPhases.id }).from(projectPhases).where(eq(projectPhases.projectId, projectId)).orderBy(asc(projectPhases.position), asc(projectPhases.createdAt));
      await swap(tx, projectPhases, siblings, op.id, op.direction);
      return op.id;
    }
    case "addTask": {
      const name = z.string().trim().min(1, "Name the task").max(300).parse(op.name);
      const position = await next(projectTasks, eq(projectTasks.phaseId, op.phaseId));
      const [row] = await tx.insert(projectTasks).values({ ...scope, projectId, phaseId: op.phaseId, name, position, owner: op.owner }).returning({ id: projectTasks.id }).catch(denied);
      return row!.id;
    }
    case "updateTask": {
      const v = taskInput.parse(op);
      // Only client tasks gate onboarding or ask for approval.
      const set = { ...v, isOnboarding: v.owner === "client" && v.isOnboarding, isApproval: v.owner === "client" && v.isApproval };
      await tx.update(projectTasks).set(set).where(inProject(projectTasks, op.id)).catch(denied);
      return op.id;
    }
    case "setDone":
      await tx.update(projectTasks).set({ done: op.done }).where(inProject(projectTasks, op.id)).catch(denied);
      return op.id;
    case "deleteTask":
      await tx.delete(projectTasks).where(inProject(projectTasks, op.id)).catch(denied);
      return op.id;
    case "moveTask": {
      const [task] = await tx.select({ phaseId: projectTasks.phaseId }).from(projectTasks).where(inProject(projectTasks, op.id));
      if (!task) return op.id;
      const siblings = await tx.select({ id: projectTasks.id }).from(projectTasks).where(eq(projectTasks.phaseId, task.phaseId)).orderBy(asc(projectTasks.position), asc(projectTasks.createdAt));
      await swap(tx, projectTasks, siblings, op.id, op.direction);
      return op.id;
    }
    case "assignTask": {
      if (op.assigneeId) {
        const [member] = await tx.select({ userId: agencyMembers.userId }).from(agencyMembers).where(and(eq(agencyMembers.agencyId, scope.agencyId), eq(agencyMembers.userId, op.assigneeId)));
        if (!member) throw new UserFacingError("Pick someone on the agency team.");
      }
      const rows = await tx.update(projectTasks).set({ assigneeId: op.assigneeId }).where(inProject(projectTasks, op.id)).returning({ id: projectTasks.id }).catch(denied);
      if (rows.length === 0) throw new UserFacingError("Task not found.");
      return op.id;
    }
    case "moveTaskToPhase": {
      const position = await next(projectTasks, eq(projectTasks.phaseId, op.phaseId));
      await tx.update(projectTasks).set({ phaseId: op.phaseId, position }).where(inProject(projectTasks, op.id)).catch(denied);
      return op.id;
    }
  }
}

async function swap(tx: UserTx, table: typeof projectPhases | typeof projectTasks, siblings: { id: string }[], id: string, direction: -1 | 1) {
  const i = siblings.findIndex((s) => s.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= siblings.length) return;
  [siblings[i], siblings[j]] = [siblings[j]!, siblings[i]!];
  for (const [position, s] of siblings.entries()) await tx.update(table).set({ position }).where(eq(table.id, s.id)).catch(denied);
}

/** The client ticks one of their own tasks (the database checks it is a client task they can see). */
export async function setClientTaskDone(tx: UserTx, taskId: string, done: boolean) {
  try {
    await tx.execute(sql`select app.set_client_task(${taskId}::uuid, ${done})`);
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "42501") throw new UserFacingError("Our team ticks this one off.");
    if (code === "P0002") throw new UserFacingError("Task not found.");
    throw orderRefusal(error) ?? error;
  }
}

// ── The client's view ───────────────────────────────────────────────────────────────────

/** The project a client sees: the one asked for, else their newest one that isn't closed. */
export async function clientProject(tx: UserTx, subAccountId: string, projectId?: string | null) {
  let id = projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null;
  if (!id) {
    const [row] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.subAccountId, subAccountId), notInArray(projects.status, [...FINISHED_PROJECT_STATUSES])))
      .orderBy(desc(projects.createdAt))
      .limit(1);
    id = row?.id ?? null;
  }
  return id ? getProject(tx, subAccountId, id) : null;
}

export async function updatesReadAt(tx: UserTx, projectId: string, userId: string) {
  const [row] = await tx.select({ readAt: projectUpdateReads.readAt }).from(projectUpdateReads).where(and(eq(projectUpdateReads.projectId, projectId), eq(projectUpdateReads.userId, userId)));
  return row?.readAt ?? null;
}

/** Records that this person has seen the project's updates up to now. */
export async function markUpdatesRead(tx: UserTx, scope: Scope, projectId: string) {
  const readAt = new Date();
  await tx
    .insert(projectUpdateReads)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, projectId, userId: scope.userId, readAt })
    .onConflictDoUpdate({ target: [projectUpdateReads.projectId, projectUpdateReads.userId], set: { readAt } });
}
