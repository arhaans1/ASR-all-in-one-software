import { canArchiveProjects, funnelTypeChoices, guideFor, listAgencyFunnelTypes, listAgencyTeam, onboardingSettings, stepLink, summarizeProject, type ProjectTask } from "@asr/core";
import { formatProjectDate, waitingFor } from "@asr/core/project-progress";
import { ArrowLeft, CalendarRange, Columns3, Eye, EyeOff, ListChecks, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { ProjectBoard } from "@/components/projects/board";
import { ClientSteps, type ClientStep } from "@/components/projects/client-steps";
import { ProjectFields } from "@/components/projects/fields";
import { FunnelLaunchCard } from "@/components/projects/funnel-launch";
import { ProjectKanban } from "@/components/projects/kanban";
import { ProjectLocked } from "@/components/projects/locked";
import { StatusPill, StatusSelect } from "@/components/projects/status-select";
import { teamLabel } from "@/components/projects/team-label";
import { ProjectTimeline } from "@/components/projects/timeline";
import { notesCount, ProjectRoad, TasksAndNotes } from "@/components/projects/workspace";
import { NotesButton } from "@/components/team-notes/panel-state";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { isClientView, loadWorkspace, requireWorkspace } from "@/lib/dashboard-tabs";
import { asUser } from "@/lib/session";
import { canSeeTeamNotes, loadTeamNotes, projectNote } from "@/lib/team-notes";
import { setStepAction } from "../../onboarding/actions";
import { boardAction, createProjectAction, deleteProjectAction, launchProjectAction, setFunnelTypeAction, setProjectStatusAction, updateProjectAction } from "../../projects/actions";

export const metadata = { title: "Project overview" };

const VIEWS = [
  { key: "list", label: "List", icon: ListChecks },
  { key: "board", label: "Board", icon: Columns3 },
  { key: "timeline", label: "Timeline", icon: CalendarRange },
] as const;
type View = (typeof VIEWS)[number]["key"];

/**
 * Project overview (docs/ONBOARDING-REVAMP.md §2): the project's tasks as a list, a board or a timeline. Locked for
 * the client until onboarding is complete (the team always sees it, with a note, and can preview the client's locked
 * view with ?preview=client); before there's a project the team picks the funnel type and launches it.
 */
export default async function ProjectOverviewPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ project?: string; view?: string; preview?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(subAccountId);
  const client = isClientView(ctx);
  const team = !client && ctx.modules.includes("projects");
  const ws = await loadWorkspace(subAccountId, sp.project ?? null);
  // A mistyped or deleted project link shows "Page not found" rather than another project.
  if (sp.project && ws.project?.id !== sp.project) notFound();
  const base = `/s/${subAccountId}`;
  const onboardingHref = `${base}/dashboard/onboarding`;
  const view: View = VIEWS.some((v) => v.key === sp.view) ? (sp.view as View) : "list";
  const project = ws.project;
  // Archiving, and anything on an archived project, is the agency owner's (docs/COMM-HUB.md "Archived clients").
  const canArchive = team && (await asUser((tx) => canArchiveProjects(tx, ctx.agency.id)));
  const frozen = project?.status === "archived" && !canArchive;
  const [operators, funnelTypes] = team
    ? await asUser(async (tx) => [await listAgencyTeam(tx, ctx.agency.id), funnelTypeChoices((await listAgencyFunnelTypes(tx, ctx.agency.id, { includeArchived: true })).types)] as const)
    : [[], []];
  // The agency's private notes: never read, let alone sent, for the client's side.
  const notes = team && (await canSeeTeamNotes(ctx)) ? await asUser((tx) => loadTeamNotes(tx, subAccountId)) : null;
  const own = team ? projectNote(project) : null;
  const panel = team && (notes || own) ? { agencyId: ctx.agency.id, subAccountId, clientName: ctx.subAccount.name, notes, project: own } : null;
  // Another project (a relaunch, an extra funnel) or a blank board; the funnel's own project is launched above.
  const newProject = team ? (
    <FormDialog trigger="New project" triggerVariant="secondary" title="New project" description="Phases and tasks are listed from the template. You can change everything afterwards." action={createProjectAction.bind(null, subAccountId)} submitLabel="Create project" wide>
      <ProjectFields operators={operators} templates={funnelTypes} canArchive={canArchive} />
    </FormDialog>
  ) : null;

  if (!project) {
    return team ? (
      <TasksAndNotes notes={panel} stickyTop="xl:top-4">
        <FunnelLaunchCard types={funnelTypes} funnelType={ws.funnelType} hasProject={false} onSave={setFunnelTypeAction.bind(null, subAccountId, null)} onLaunch={launchProjectAction.bind(null, subAccountId)} />
        {!ws.onboardingDone ? (
          <p className="text-sm text-muted">
            Your client can start onboarding now ({ws.checklist.filter((c) => c.done).length}/{ws.checklist.length} steps done). Once you launch the project, they can&apos;t see it until onboarding is done; you can, because you&apos;re on the team.
          </p>
        ) : null}
        <p className="flex flex-wrap items-center gap-3 text-sm text-muted">Need a different board? {newProject}</p>
      </TasksAndNotes>
    ) : (
      <EmptyState icon={Sparkles} title="Your project will appear here">
        Our team sets it up as soon as you&apos;ve finished onboarding. <Link href={onboardingHref} className="font-medium text-brand hover:underline">Go to onboarding</Link>.
      </EmptyState>
    );
  }

  if (client && ws.locked) return <ProjectLocked checklist={ws.checklist} onboardingHref={onboardingHref} projectName={project.name} onTick={setStepAction.bind(null, subAccountId)} />;
  const projectHref = `${base}/dashboard/project${sp.project ? `?project=${encodeURIComponent(sp.project)}` : ""}`;
  const previewHref = `${base}/dashboard/project?${new URLSearchParams({ ...(sp.project ? { project: sp.project } : {}), preview: "client" })}`;
  // The team's look at what the client sees right now (read-only: no ticking from the preview).
  if (!client && ws.locked && sp.preview === "client") {
    return (
      <>
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand/30 bg-brand-soft px-4 py-2 text-sm text-ink">
          <Eye className="size-4 text-brand" aria-hidden />
          <span className="min-w-0 flex-1">Preview: this is what your client sees on Project overview right now.</span>
          <Link href={projectHref} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Back to the team view
          </Link>
        </div>
        <ProjectLocked checklist={ws.checklist} onboardingHref={onboardingHref} projectName={project.name} />
      </>
    );
  }

  const summary = summarizeProject(project.phases);
  // Required steps first: only they hold the lock.
  const missing = ws.checklist.filter((c) => !c.done).sort((a, b) => Number(b.required) - Number(a.required));
  const href = (v: View) => `${base}/dashboard/project?${new URLSearchParams({ ...(sp.project ? { project: sp.project } : {}), ...(v === "list" ? {} : { view: v }) })}`;

  // The client's own tasks after onboarding (approvals, recordings, handover), each with its short guide.
  const settings = onboardingSettings(ctx.agency.branding);
  const toStep = (t: ProjectTask): ClientStep => {
    const guide = guideFor(t.taskKey, { agencyName: ctx.agency.name, metaBusinessId: settings.metaBusinessId, metaInstructions: settings.metaInstructions, metaVideoUrl: settings.metaVideoUrl, steps: ws.checklist });
    const links = { driveFolderUrl: null, assetsFolderUrl: null, startVideoUrl: null, worksheetUrl: null, welcomeVideoUrl: null, intakeUrl: onboardingHref };
    return {
      id: t.id,
      name: t.name,
      done: t.done,
      isApproval: t.isApproval,
      isOnboarding: t.isOnboarding,
      waitingFor: waitingFor(t, project.phases.flatMap((p) => p.tasks))?.name ?? null,
      guide,
      actions: (guide.actions ?? []).flatMap((a) => {
        const url = a.url ?? (a.source ? stepLink(a.source, links) : null);
        return url ? [{ label: a.label, url, primary: a.primary }] : [];
      }),
      embedUrl: null,
    };
  };
  const clientSteps = client ? summary.clientPending.filter((t) => !t.isOnboarding).map(toStep) : [];
  const clientDone = client ? project.phases.flatMap((p) => p.tasks).filter((t) => t.owner === "client" && t.done && !t.isOnboarding).map(toStep) : [];

  const board = (
    <>
      {view === "list" ? (
        <ProjectBoard phases={project.phases} canEdit={team} sequential={Boolean(project.funnelType)} onOp={boardAction.bind(null, subAccountId, project.id)} createdAt={project.createdAt} team={team ? operators : undefined} teamLabel={teamLabel(ctx.agency.name)} />
      ) : view === "board" ? (
        <ProjectKanban phases={project.phases} canEdit={team} onOp={team ? boardAction.bind(null, subAccountId, project.id) : undefined} />
      ) : (
        <Card>
          <CardBody>
            <ProjectTimeline phases={project.phases} createdAt={project.createdAt} />
          </CardBody>
        </Card>
      )}
    </>
  );

  return (
    <>
      {!client && ws.locked ? (
        <div role="status" data-testid="client-lock-note" className="mb-4 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm text-ink">
          <div className="flex flex-wrap items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-warning/15 text-warning">
              <EyeOff className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                Your client can&apos;t see this yet. It unlocks for them when onboarding is done ({ws.checklist.filter((c) => c.done).length}/{ws.checklist.length}).
              </p>
              <p className="mt-0.5 text-muted">You can see it because you&apos;re on the team.{team ? " Tick a step on the list if it was covered another way." : ""}</p>
              {missing.length ? (
                <div className="mt-3">
                  <p className="text-xs font-medium text-muted">Still missing</p>
                  <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Still missing">
                    {missing.map((c) => (
                      <li key={c.key} className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs text-ink">
                        {c.label}
                        {c.required ? null : <span className="ml-1 text-subtle">(optional)</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 max-sm:basis-full max-sm:pl-11">
              <Link href={onboardingHref} className={buttonClass("secondary", "sm")}>See onboarding</Link>
              <Link href={previewHref} className={buttonClass("ghost", "sm")}>
                <Eye className="size-4" aria-hidden /> Preview as client
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-ink">
            {project.name}
            {team ? <StatusSelect key={project.id} value={project.status} canArchive={canArchive} onChange={setProjectStatusAction.bind(null, subAccountId, project.id)} /> : <StatusPill value={project.status} />}
          </h2>
          <p className="text-sm text-muted">
            {summary.percent}% done · {summary.done}/{summary.total} tasks
            {summary.nextDue ? ` · ${summary.overdue ? "Overdue" : "Next due"}: ${summary.nextDue.phase}, ${formatProjectDate(summary.nextDue.date)}` : ""}
          </p>
        </div>
        {ws.projects.length > 1 ? (
          <nav className="flex flex-wrap gap-1 text-sm" aria-label="Projects">
            {ws.projects.map((p) => (
              <Link key={p.id} href={`${base}/dashboard/project?project=${p.id}`} className={cn("rounded-md px-2.5 py-1", p.id === project.id ? "bg-action text-on-action" : "text-muted hover:bg-surface-muted")}>
                {p.name}
              </Link>
            ))}
          </nav>
        ) : null}
        {panel ? <NotesButton count={notesCount(panel)} /> : null}
        <div className="inline-flex rounded-lg border border-line bg-surface p-0.5" role="tablist" aria-label="View">
          {VIEWS.map((v) => (
            <Link key={v.key} href={href(v.key)} role="tab" aria-selected={view === v.key} className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm", view === v.key ? "bg-brand-soft font-medium text-brand" : "text-muted hover:text-ink")}>
              <v.icon className="size-4" /> {v.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="mb-4">
        <ProjectRoad project={project} audience={client ? "client" : "team"} clientName={ctx.subAccount.name} funnelName={project.funnelType === ws.funnelType ? (ws.funnelTypeName ?? null) : null} />
      </div>

      {clientSteps.length || clientDone.length ? (
        <section id="steps" className="mb-6 scroll-mt-20">
          <h3 className="mb-3 flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
            Waiting on you {clientSteps.length ? <Badge tone="warning">{clientSteps.length} waiting on you</Badge> : <Badge tone="success">Nothing waiting on you</Badge>}
          </h3>
          <ClientSteps steps={clientSteps} done={clientDone} onSet={setStepAction.bind(null, subAccountId)} />
        </section>
      ) : null}

      <TasksAndNotes
        notes={panel}
        stickyTop="xl:top-4"
        footer={
          team ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader title="Where it stands" />
                <CardBody className="space-y-2 text-sm">
                  <p className="flex justify-between"><span className="text-muted">Progress</span><span className="font-medium text-ink">{summary.percent}% · {summary.done}/{summary.total}</span></p>
                  <p className="flex justify-between"><span className="text-muted">Waiting on client</span><span className="font-medium text-ink">{summary.clientPending.length}</span></p>
                  <p className="flex justify-between"><span className="text-muted">Team to-dos</span><span className="font-medium text-ink">{summary.teamPending.length}</span></p>
                  <p className="flex justify-between"><span className="text-muted">Manager</span><span className="font-medium text-ink">{project.operatorName ?? "Not set"}</span></p>
                  {summary.clientPending.length ? (
                    <div className="border-t border-line pt-2">
                      <p className="mb-1 text-xs font-medium text-muted">The client can do now</p>
                      <ul className="list-disc space-y-0.5 pl-4 text-ink">
                        {summary.clientPending.slice(0, 6).map((t) => <li key={t.id}>{t.name}</li>)}
                      </ul>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                    {newProject}
                    {frozen ? null : (
                      <FormDialog trigger="Edit project" triggerVariant="secondary" title="Edit project" action={updateProjectAction.bind(null, subAccountId, project.id)} submitLabel="Save" wide>
                        <ProjectFields operators={operators} defaults={project} canArchive={canArchive} />
                      </FormDialog>
                    )}
                  </div>
                </CardBody>
              </Card>
              <FunnelLaunchCard types={funnelTypes} funnelType={ws.funnelType} hasProject onSave={setFunnelTypeAction.bind(null, subAccountId, project.id)} />
              {frozen ? null : <Card>
                <CardHeader title="Delete project" description="Removes its phases, tasks and notes. The client's onboarding answers and files stay." />
                <CardBody>
                  <ActionForm action={deleteProjectAction.bind(null, subAccountId, project.id)}>
                    <SubmitButton variant="danger" size="sm" confirm="Delete this project for good, with its tasks? It can't be undone.">Delete project</SubmitButton>
                  </ActionForm>
                </CardBody>
              </Card>}
            </div>
          ) : null
        }
      >
        {board}
      </TasksAndNotes>
    </>
  );
}
