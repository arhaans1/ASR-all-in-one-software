import { projects, type UserTx } from "@asr/db";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getClientIntake, listIntakeQuestionFiles, listIntakeUploads, tickClientSteps } from "./client-intake";
import { INTAKE_UPLOADS, intakeStepsDone, withQuestionFiles } from "./client-intake-form";
import { accountIntakeForm, accountOnboardingSteps } from "./delivery";
import { UserFacingError } from "./errors";
import { stepWizardSection, type OnboardingStep } from "./onboarding-steps";
import { isOnboardingTask, summarizeProject, type ProjectTaskLike } from "./project-progress";
import { FINISHED_PROJECT_STATUSES } from "./project-templates";
import { funnelTypeLabel, savedFunnelTypeName } from "./agency-funnel-types";
import { getFunnelType, getProject, updatesReadAt } from "./projects";

/**
 * The client account's Dashboard tabs (docs/ONBOARDING-REVAMP.md §2): the funnel type, the project in hand, how far
 * onboarding is and whether some of it is still missing. Everything is read as the signed-in person
 * (RLS), so the client and the team each get what they may see.
 */

/** One step of the client's onboarding checklist (the agency's steps, docs/ONBOARDING-REVAMP.md §9). */
export type OnboardingItem = {
  key: string;
  label: string;
  /** The Onboarding tab section that covers it; null for link and custom steps, which the client ticks. */
  step: string | null;
  required: boolean;
  help?: string;
  url?: string;
  /** The project task to tick (link and custom steps), once there's a project. */
  taskId: string | null;
  done: boolean;
};

/** Projects of the account, newest first, without the finished ones (closed, archived) unless asked. */
export async function accountProjects(tx: UserTx, subAccountId: string, withFinished = false) {
  return tx
    .select({ id: projects.id, name: projects.name, status: projects.status, createdAt: projects.createdAt })
    .from(projects)
    .where(and(eq(projects.subAccountId, subAccountId), withFinished ? undefined : notInArray(projects.status, [...FINISHED_PROJECT_STATUSES])))
    .orderBy(desc(projects.createdAt));
}

/**
 * Onboarding as a checklist: a step is done when its project task is ticked (the intake ticks them, the client ticks
 * link and custom steps, the team can tick one by hand) or, before there's a project, when the intake covers it.
 */
export function onboardingChecklist(steps: readonly OnboardingStep[], intakeDone: readonly string[], tasks: { id?: string; taskKey: string | null; done: boolean; owner?: string }[] | null): OnboardingItem[] {
  return steps.map((s) => {
    const task = tasks?.find((t) => t.taskKey === s.key && (t.owner ?? "client") === "client");
    return {
      key: s.key,
      label: s.name,
      step: stepWizardSection(s),
      required: s.required,
      ...(s.help ? { help: s.help } : {}),
      ...(s.url ? { url: s.url } : {}),
      taskId: task?.id ?? null,
      done: Boolean(task?.done) || intakeDone.includes(s.key),
    };
  });
}

/**
 * Whether someone sees the client side of Onboarding and the Project overview: everyone who signs in
 * at the client-account level is the client, whatever their role or modules there (owners and admins included). Only
 * the agency's own team (agency-wide members) and platform staff see the team side. The agency's own (internal)
 * account has no client.
 */
export function seesClientSide(a: { level: string; agencyMember: boolean; subAccount: { kind: string } }): boolean {
  return !a.agencyMember && a.level !== "platform_admin" && a.subAccount.kind === "client";
}

/**
 * Project boards are the agency team's work: creating, launching, editing, notes, status and funnel type are refused
 * for the client side (seesClientSide), whatever their role. The database refuses the same writes
 * (app.project_team_side, migration 0915); this gives the clear message first. The client ticks their own steps with
 * setClientTaskDone.
 */
export function assertTeamSide(a: Parameters<typeof seesClientSide>[0]): void {
  if (seesClientSide(a)) throw new UserFacingError("Only your agency's team can change the project.");
}

/** What a client login held by the account's onboarding lock is shown of a project: its name and onboarding steps, nothing else. */
export function lockedProjectView<T extends ProjectTaskLike & { id: string; name: string }>(p: { id: string; name: string; phases: { tasks: T[] }[] }) {
  return {
    id: p.id,
    name: p.name,
    locked: true as const,
    message: "The project opens once onboarding is complete. These are the onboarding steps.",
    onboarding: p.phases.flatMap((ph) => ph.tasks.filter(isOnboardingTask).map((t) => ({ id: t.id, name: t.name, done: t.done }))),
  };
}

/**
 * Whether the project still waits for onboarding: some required onboarding step isn't done. It holds nothing back (the
 * client sees the project and ticks their tasks in any stage); the Project overview lists what's missing.
 */
export function onboardingMissing(phases: Parameters<typeof summarizeProject>[0]): boolean {
  const s = summarizeProject(phases);
  return s.hasOnboarding && !s.onboardingComplete;
}

const UPLOAD_STEPS: readonly string[] = Object.values(INTAKE_UPLOADS).map((u) => u.step);

/**
 * The client's file steps (logo, photos, testimonials) the intake and the Library cover (intakeDone) whose tasks aren't
 * ticked yet. Only the file steps catch up on a read; the others tick when the client saves the form, as before.
 */
export function pendingIntakeSteps(tasks: readonly { taskKey: string | null; done: boolean; owner?: string }[], intakeDone: readonly string[]): string[] {
  return [...new Set(tasks.filter((t) => !t.done && (t.owner ?? "client") === "client" && t.taskKey && UPLOAD_STEPS.includes(t.taskKey) && intakeDone.includes(t.taskKey)).map((t) => t.taskKey!))];
}

/** `readerId`: the person whose "updates read until" time comes with the project (the Dashboard's Updates card). */
export async function getClientWorkspace(tx: UserTx, subAccountId: string, projectId?: string | null, readerId?: string | null) {
  // Sent together, so nearly all of it is one round trip; only the library files wait for their folders, and the
  // project for the list (a second one, together). The account's steps are read once, for the checklist and the form.
  const stepsLoad = accountOnboardingSteps(tx, subAccountId);
  const wanted = projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null;
  const listLoad = accountProjects(tx, subAccountId);
  const projectLoad = (wanted ? Promise.resolve(wanted) : listLoad.then((l) => l[0]?.id ?? null)).then(async (id) =>
    id ? Promise.all([getProject(tx, subAccountId, id), readerId ? updatesReadAt(tx, id, readerId) : null]) : null,
  );
  const [projectAndRead, funnelType, savedName, list, intake, uploads, files, steps, form] = await Promise.all([
    projectLoad,
    getFunnelType(tx, subAccountId),
    savedFunnelTypeName(tx, subAccountId),
    listLoad,
    getClientIntake(tx, subAccountId),
    listIntakeUploads(tx, subAccountId),
    listIntakeQuestionFiles(tx, subAccountId),
    stepsLoad,
    accountIntakeForm(tx, subAccountId, stepsLoad),
  ]);
  let project = projectAndRead?.[0] ?? null;
  const intakeDone = intakeStepsDone(withQuestionFiles(intake.answers, files), intake.secretsSaved.map((s) => s.kind), intake.status === "submitted", [...new Set(uploads.map((u) => u.kind))], form.sections);
  // Catch up: a file step the Library covers but whose task isn't ticked yet (the team put the logo straight into the
  // Library, or the files were there before the project) is ticked now, without a
  // re-upload. Nothing is written when everything already matches.
  const pending = project ? pendingIntakeSteps(project.phases.flatMap((p) => p.tasks), intakeDone) : [];
  const caughtUp = pending.length
    ? await tx.transaction((sp) => tickClientSteps(sp, subAccountId, pending)).catch((error: unknown) => {
        // Reading the workspace never fails because of the catch-up; the next save ticks them instead.
        console.error("onboarding catch-up failed", (error as Error)?.message);
        return [] as string[];
      })
    : [];
  if (caughtUp.length && project) project = await getProject(tx, subAccountId, project.id);
  const checklist = onboardingChecklist(steps, intakeDone, project ? project.phases.flatMap((p) => p.tasks) : null);
  return {
    funnelType,
    /** Its name, for the client too (who can't read the agency's list). */
    funnelTypeName: funnelTypeLabel(funnelType, savedName),
    projects: list,
    project,
    /** When `readerId` last saw the project's updates. */
    updatesReadAt: projectAndRead?.[1] ?? null,
    intake: { status: intake.status, completion: intake.completion },
    checklist,
    /** Every required step done (optional ones don't hold the project back). */
    onboardingDone: checklist.every((c) => c.done || !c.required),
    /** Some required onboarding step of the project isn't done yet. */
    onboardingMissing: project ? onboardingMissing(project.phases) : false,
    /** Steps this read ticked to catch up with the intake and the Library (loadClientWorkspace then finishes onboarding if that completed it). */
    caughtUp,
  };
}
export type ClientWorkspace = Awaited<ReturnType<typeof getClientWorkspace>>;
