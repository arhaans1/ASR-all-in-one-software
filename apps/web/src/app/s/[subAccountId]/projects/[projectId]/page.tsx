import { buildJourney, funnelLabel, getClientIntake, getIntakeOverview, getProject, intakeLinkRecipients, listAgencyTeam, listFunnels, projectStatusLabel, summarizeProject } from "@asr/core";
import { FUNNEL_TYPES } from "@asr/core/project-templates";
import { formatProjectDate } from "@asr/core/project-progress";
import { ArrowLeft, ExternalLink, FolderOpen, Image as ImageIcon, PlayCircle, FileText } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { ProjectBoard } from "@/components/projects/board";
import { ProjectFields } from "@/components/projects/fields";
import { IntakeOverviewView } from "@/components/projects/intake-overview";
import { RoadToLaunch } from "@/components/projects/road";
import { STAGE_TONE } from "@/components/projects/stage";
import { cn } from "@/components/ui/cn";
import { Badge, buttonClass, Card, CardBody, CardHeader, Checkbox, Label, PageHeader, SelectField, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { applyTemplateAction, boardAction, deleteProjectAction, saveNotesAction, updateProjectAction } from "../actions";
import { applyIntakeTaxAction, connectIntakeGatewayTeamAction, intakeToCamAction, revealIntakeSecretAction, sendIntakeLinkAction } from "../intake-actions";

export const metadata = { title: "Project" };

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ subAccountId: string; projectId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { subAccountId, projectId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) notFound();
  const tab = (await searchParams).tab === "intake" ? "intake" : "board";
  const ctx = await requireModule(subAccountId, "projects");
  const [project, operators, intake, overview, funnels, recipients] = await asUser((tx) =>
    Promise.all([
      getProject(tx, subAccountId, projectId),
      listAgencyTeam(tx, ctx.agency.id),
      getClientIntake(tx, subAccountId),
      tab === "intake" ? getIntakeOverview(tx, subAccountId) : null,
      tab === "intake" ? listFunnels(tx, subAccountId) : [],
      tab === "intake" ? intakeLinkRecipients(tx, subAccountId) : null,
    ]),
  );
  if (!project) notFound();
  const base = `/s/${subAccountId}/projects/${projectId}`;

  const summary = summarizeProject(project.phases);
  const journey = buildJourney(summary);
  const links = [
    { label: "Drive folder", url: project.driveFolderUrl, icon: FolderOpen },
    { label: "Assets folder", url: project.assetsFolderUrl, icon: ImageIcon },
    { label: "Start Here video", url: project.startVideoUrl, icon: PlayCircle },
    { label: "Onboarding worksheet", url: project.worksheetUrl, icon: FileText },
  ];

  return (
    <>
      <Link href={`/s/${subAccountId}/projects`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Projects
      </Link>
      <PageHeader
        title={project.name}
        description={[funnelLabel(project.funnelType), projectStatusLabel(project.status), project.operatorName ? `Managed by ${project.operatorName}` : "No project manager yet"].filter(Boolean).join(" · ")}
        actions={
          <>
            <Badge tone={STAGE_TONE[summary.stage.key]}>{summary.stage.label}</Badge>
            <Link href={`/s/${subAccountId}/onboarding?project=${projectId}`} className={buttonClass("ghost", "md")}>Client's view</Link>
            <FormDialog trigger="Edit" triggerVariant="secondary" title="Edit project" action={updateProjectAction.bind(null, subAccountId, projectId)} submitLabel="Save" wide>
              <ProjectFields operators={operators} defaults={project} />
            </FormDialog>
          </>
        }
      />

      {journey ? (
        <Card className="mb-6">
          <CardHeader title="Road to launch" description={journey.current ? `Now: ${journey.current.title}` : "Everything is done 🎉"} />
          <CardBody>
            <RoadToLaunch journey={journey} audience="team" />
          </CardBody>
        </Card>
      ) : null}

      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Project">
        {([["board", "Board", base], ["intake", `Intake · ${intake.completion}%`, `${base}?tab=intake`]] as const).map(([key, label, href]) => (
          <Link key={key} href={href} aria-current={tab === key ? "page" : undefined} className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", tab === key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
            {label}
          </Link>
        ))}
      </nav>

      {overview ? (
        <IntakeOverviewView
          subAccountId={subAccountId}
          intake={overview}
          funnels={funnels.map((f) => ({ id: f.id, name: f.name }))}
          defaultFunnelId={funnels.find((f) => f.type === "cam")?.id ?? funnels[0]?.id ?? null}
          recipients={recipients}
          actions={{
            sendLink: sendIntakeLinkAction.bind(null, subAccountId),
            reveal: revealIntakeSecretAction.bind(null, subAccountId),
            applyTax: applyIntakeTaxAction.bind(null, subAccountId, projectId),
            connectGateway: connectIntakeGatewayTeamAction.bind(null, subAccountId, projectId),
            toCam: intakeToCamAction.bind(null, subAccountId),
          }}
        />
      ) : (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
        <ProjectBoard phases={project.phases} canEdit sequential={Boolean(project.funnelType)} onOp={boardAction.bind(null, subAccountId, projectId)} team={operators} />

        <div className="space-y-6">
          <Card>
            <CardHeader title="Where it stands" />
            <CardBody className="space-y-2 text-sm">
              <p className="flex justify-between"><span className="text-muted">Progress</span><span className="font-medium text-ink">{summary.percent}% · {summary.done}/{summary.total}</span></p>
              <p className="flex justify-between"><span className="text-muted">Waiting on client</span><span className="font-medium text-ink">{summary.clientPending.length}</span></p>
              <p className="flex justify-between"><span className="text-muted">Team to-dos</span><span className="font-medium text-ink">{summary.teamPending.length}</span></p>
              {summary.nextDue ? (
                <p className="flex justify-between gap-2">
                  <span className="text-muted">{summary.overdue ? "Overdue" : summary.nextDue.kind === "submit" ? "Send for approval by" : "Next due"}</span>
                  <span className={summary.overdue ? "font-medium text-danger" : "font-medium text-ink"}>{summary.nextDue.phase} · {formatProjectDate(summary.nextDue.date)}</span>
                </p>
              ) : null}
              {summary.clientPending.length ? (
                <div className="border-t border-line pt-2">
                  <p className="mb-1 text-xs font-medium text-muted">The client can do now</p>
                  <ul className="list-disc space-y-0.5 pl-4 text-ink">
                    {summary.clientPending.slice(0, 6).map((t) => <li key={t.id}>{t.name}</li>)}
                  </ul>
                </div>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Client links" description="Shown to the client in their onboarding." />
            <CardBody className="space-y-2 text-sm">
              {links.map((l) =>
                l.url ? (
                  <a key={l.label} href={l.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-ink hover:text-brand">
                    <l.icon className="size-4 text-muted" /> {l.label} <ExternalLink className="ml-auto size-3.5 text-muted" />
                  </a>
                ) : (
                  <p key={l.label} className="flex items-center gap-2 text-muted"><l.icon className="size-4" /> {l.label}: not set</p>
                ),
              )}
            </CardBody>
          </Card>

          {project.notes ? (
            <Card>
              <CardHeader title="Team notes" description="Only your team sees these." />
              <CardBody>
                <ActionForm action={saveNotesAction.bind(null, subAccountId, projectId)} className="space-y-3">
                  <div>
                    <Label htmlFor="notes">Notes</Label>
                    <Textarea id="notes" name="notes" rows={5} defaultValue={project.notes.notes} />
                  </div>
                  <div>
                    <Label htmlFor="links" hint="one per line">Important links</Label>
                    <Textarea id="links" name="links" rows={3} defaultValue={project.notes.links} />
                  </div>
                  {project.notes.links ? (
                    <ul className="space-y-1 text-sm">
                      {project.notes.links.split(/\s+/).filter((u) => /^https:\/\//.test(u)).map((u) => (
                        <li key={u} className="truncate"><a href={u} target="_blank" rel="noreferrer" className="text-brand hover:underline">{u}</a></li>
                      ))}
                    </ul>
                  ) : null}
                  <SubmitButton size="sm">Save notes</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Add a template" description="Lists a template's phases and tasks on this board." />
            <CardBody>
              <ActionForm action={applyTemplateAction.bind(null, subAccountId, projectId)} className="space-y-3">
                <SelectField label="Template" name="template" defaultValue={project.funnelType ?? "CAM"}>
                  {FUNNEL_TYPES.map((f) => <option key={f.value} value={f.value}>{f.longName}</option>)}
                </SelectField>
                <Checkbox name="replace" label="Replace the current board (removes its phases and tasks)" />
                <SubmitButton size="sm" variant="secondary">Add template</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Delete project" description="Removes its phases, tasks and notes." />
            <CardBody>
              <ActionForm action={deleteProjectAction.bind(null, subAccountId, projectId)}>
                <SubmitButton variant="danger" size="sm" confirm="Delete this project for good, with its tasks? It can't be undone.">Delete project</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
      </div>
      )}
    </>
  );
}
