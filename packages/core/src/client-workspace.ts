import { projects, type UserTx } from "@asr/db";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getClientIntake, listIntakeUploads } from "./client-intake";
import { intakeStepsDone, type IntakeStepKey } from "./client-intake-form";
import { summarizeProject } from "./project-progress";
import { FINISHED_PROJECT_STATUSES } from "./project-templates";
import { accountFunnelTypeName } from "./agency-funnel-types";
import { getFunnelType, getProject } from "./projects";

/**
 * The client account's Dashboard tabs (docs/ONBOARDING-REVAMP.md §2): the funnel type, the project in hand, how far
 * onboarding is and whether the Project overview is open for the client. Everything is read as the signed-in person
 * (RLS), so the client and the team each get what they may see.
 */

/** The seven things onboarding needs, in the order the client sees them, with the Onboarding step that covers each. */
export const ONBOARDING_CHECKLIST: { key: IntakeStepKey; label: string; step: string }[] = [
  { key: "fill_worksheet", label: "Onboarding form (worksheet)", step: "contact" },
  { key: "upload_logo", label: "Logo", step: "files" },
  { key: "upload_images", label: "Coach photos", step: "files" },
  { key: "upload_testimonials", label: "Testimonials & case studies", step: "files" },
  { key: "meta_access", label: "Meta (Facebook + Instagram) access", step: "meta" },
  { key: "payment_gateway", label: "Razorpay keys or login", step: "payment" },
  { key: "domain_access", label: "Domain / DNS access", step: "domain" },
];

export type OnboardingItem = (typeof ONBOARDING_CHECKLIST)[number] & { done: boolean };

/** Projects of the account, newest first, without the finished ones (closed, archived) unless asked. */
export async function accountProjects(tx: UserTx, subAccountId: string, withFinished = false) {
  return tx
    .select({ id: projects.id, name: projects.name, status: projects.status, createdAt: projects.createdAt })
    .from(projects)
    .where(and(eq(projects.subAccountId, subAccountId), withFinished ? undefined : notInArray(projects.status, [...FINISHED_PROJECT_STATUSES])))
    .orderBy(desc(projects.createdAt));
}

/**
 * Onboarding as a checklist: a step is done when its project task is ticked (the intake ticks them, the team can tick
 * one by hand) or, before there's a project, when the intake covers it.
 */
export function onboardingChecklist(intakeDone: readonly string[], tasks: { taskKey: string | null; done: boolean; isOnboarding: boolean }[] | null): OnboardingItem[] {
  return ONBOARDING_CHECKLIST.map((item) => {
    const task = tasks?.find((t) => t.isOnboarding && t.taskKey === item.key);
    return { ...item, done: Boolean(task?.done) || intakeDone.includes(item.key) };
  });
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
  const [funnelType, list, intake, uploads] = await Promise.all([getFunnelType(tx, subAccountId), accountProjects(tx, subAccountId), getClientIntake(tx, subAccountId), listIntakeUploads(tx, subAccountId)]);
  const wanted = projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null;
  const id = wanted ?? list[0]?.id ?? null;
  const project = id ? await getProject(tx, subAccountId, id) : null;
  const intakeDone = intakeStepsDone(intake.answers, intake.secretsSaved.map((s) => s.kind), intake.status === "submitted", [...new Set(uploads.map((u) => u.kind))]);
  const checklist = onboardingChecklist(intakeDone, project ? project.phases.flatMap((p) => p.tasks) : null);
  return {
    funnelType,
    /** Its name, for the client too (who can't read the agency's list). */
    funnelTypeName: await accountFunnelTypeName(tx, subAccountId, funnelType),
    projects: list,
    project,
    intake: { status: intake.status, completion: intake.completion },
    checklist,
    onboardingDone: checklist.every((c) => c.done),
    locked: project ? projectLocked(project.phases) : true,
  };
}
export type ClientWorkspace = Awaited<ReturnType<typeof getClientWorkspace>>;
