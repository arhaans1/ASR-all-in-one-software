import { FINISHED_PROJECT_STATUSES, getFunnelType, listAgencyTeam, listProjects, projectStatusLabel, funnelLabel } from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { FolderKanban } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { ProjectFields } from "@/components/projects/fields";
import { FunnelLaunchCard } from "@/components/projects/funnel-launch";
import { STAGE_TONE } from "@/components/projects/stage";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { createProjectAction, launchProjectAction, setFunnelTypeAction } from "./actions";

export const metadata = { title: "Projects" };

export default async function ProjectsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "projects");
  const [list, operators, funnelType] = await asUser((tx) => Promise.all([listProjects(tx, { subAccountId }), listAgencyTeam(tx, ctx.agency.id), getFunnelType(tx, subAccountId)]));
  const current = list.filter((p) => !(FINISHED_PROJECT_STATUSES as readonly string[]).includes(p.status)).at(-1) ?? null;
  const funnel = (
    <div className="mb-6">
      <FunnelLaunchCard funnelType={funnelType} hasProject={Boolean(current)} onSave={setFunnelTypeAction.bind(null, subAccountId, current?.id ?? null)} onLaunch={launchProjectAction.bind(null, subAccountId)} />
    </div>
  );
  const create = (
    <FormDialog trigger="New project" title="New project" description="Phases and tasks are listed from the template. You can change everything afterwards." action={createProjectAction.bind(null, subAccountId)} submitLabel="Create project" wide>
      <ProjectFields operators={operators} withTemplate />
    </FormDialog>
  );
  return (
    <>
      <PageHeader title="Projects" description="What your team is building for this client, what the client still has to do, and when it's due." actions={create} />
      {funnel}
      {list.length === 0 ? (
        <EmptyState icon={FolderKanban} title="No projects yet">
          Launch the project from the client&apos;s funnel type: onboarding steps for the client, then your team&apos;s work, with due dates counted in business days.
        </EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {list.map((p) => (
            <Link key={p.id} href={`/s/${subAccountId}/projects/${p.id}`} className="group rounded-xl border border-line bg-surface p-4 shadow-xs hover:border-brand/40">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink group-hover:underline">{p.name}</p>
                  <p className="text-xs text-muted">
                    {[funnelLabel(p.funnelType), projectStatusLabel(p.status), p.operatorName].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <Badge tone={STAGE_TONE[p.progress.stage.key]}>{p.progress.stage.label}</Badge>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-muted">
                <div className="h-full rounded-full bg-brand" style={{ width: `${p.progress.percent}%` }} />
              </div>
              <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-muted">
                <span>{p.progress.percent}% done</span>
                {p.progress.currentPhase ? <span>Now: {p.progress.currentPhase}</span> : null}
                {p.progress.clientPending ? <span>{p.progress.clientPending} waiting on client</span> : null}
                {p.progress.nextDue ? <span className={cn(p.progress.overdue && "font-medium text-danger")}>{p.progress.overdue ? "Overdue · " : "Next due "}{formatProjectDate(p.progress.nextDue.date)}</span> : null}
              </p>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
