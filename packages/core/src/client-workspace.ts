import { projects, type UserTx } from "@asr/db";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getClientIntake, listIntakeUploads } from "./client-intake";
import { intakeStepsDone } from "./client-intake-form";
import { accountIntakeForm, accountOnboardingSteps } from "./delivery";
import { stepWizardSection, type OnboardingStep } from "./onboarding-steps";
import { summarizeProject } from "./project-progress";
import { FINISHED_PROJECT_STATUSES } from "./project-templates";
import { accountFunnelTypeName } from "./agency-funnel-types";
import { getFunnelType, getProject } from "./projects";

/**
 * The client account's Dashboard tabs (docs/ONBOARDING-REVAMP.md §2): the funnel type, the project in hand, how far
 * onboarding is and whether the Project overview is open for the client. Everything is read as the signed-in person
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
 * Whether someone sees the client side of Onboarding and the Project overview (and so the lock): the client's own
 * people in a client account, whatever their role there, including the account's owner and admins. The agency's team
 * (agency-wide members) and platform staff on a support grant see the team side. A client-account member given the
 * Projects module one by one (a freelancer the agency added to this account only) counts as team too.
 */
export function seesClientSide(a: { level: string; modules: readonly string[]; agencyMember: boolean; subAccount: { kind: string } }): boolean {
  if (a.agencyMember || a.level === "platform_admin" || a.subAccount.kind !== "client") return false;
  return a.level === "admin" || !a.modules.includes("projects");
}

/**
 * Whether the Project overview is locked: until every onboarding step of the project is done. Only the client is held
 * back; the team always sees the project (with a note that it's locked for the client).
 */
export function projectLocked(phases: Parameters<typeof summarizeProject>[0]): boolean {
  const s = summarizeProject(phases);
  return s.hasOnboarding && !s.onboardingComplete;
}

export async function getClientWorkspace(tx: UserTx, subAccountId: string, projectId?: string | null) {
  const [funnelType, list, intake, uploads, steps, form] = await Promise.all([
    getFunnelType(tx, subAccountId),
    accountProjects(tx, subAccountId),
    getClientIntake(tx, subAccountId),
    listIntakeUploads(tx, subAccountId),
    accountOnboardingSteps(tx, subAccountId),
    accountIntakeForm(tx, subAccountId),
  ]);
  const wanted = projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null;
  const id = wanted ?? list[0]?.id ?? null;
  const project = id ? await getProject(tx, subAccountId, id) : null;
  const intakeDone = intakeStepsDone(intake.answers, intake.secretsSaved.map((s) => s.kind), intake.status === "submitted", [...new Set(uploads.map((u) => u.kind))], form.sections);
  const checklist = onboardingChecklist(steps, intakeDone, project ? project.phases.flatMap((p) => p.tasks) : null);
  return {
    funnelType,
    /** Its name, for the client too (who can't read the agency's list). */
    funnelTypeName: await accountFunnelTypeName(tx, subAccountId, funnelType),
    projects: list,
    project,
    intake: { status: intake.status, completion: intake.completion },
    checklist,
    /** Every required step done (optional ones don't hold the project back). */
    onboardingDone: checklist.every((c) => c.done || !c.required),
    locked: project ? projectLocked(project.phases) : true,
  };
}
export type ClientWorkspace = Awaited<ReturnType<typeof getClientWorkspace>>;
