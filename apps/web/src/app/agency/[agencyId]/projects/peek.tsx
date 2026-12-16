import { PROJECT_STATUSES, summarizeProject, type getProject } from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { ExternalLink } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ProjectBoard } from "@/components/projects/board";
import { STAGE_TONE } from "@/components/projects/stage";
import { StatusSelect } from "@/components/projects/status-select";
import { Badge, buttonClass } from "@/components/ui";
import { agencyBoardAction, setProjectStatusAction } from "./actions";

type Project = NonNullable<Awaited<ReturnType<typeof getProject>>>;
type Member = { userId: string; name: string | null; email: string | null };

/** One project at a glance, opened from the agency's Projects page: next steps, what the client owes, and the board itself. */
export function ProjectPeek({ agencyId, project, team, funnelName }: { agencyId: string; project: Project; team: Member[]; funnelName: string | null }) {
  const s = summarizeProject(project.phases);
  const who = (id: string | null | undefined) => {
    const m = id ? team.find((x) => x.userId === id) : null;
    return m ? m.name || m.email : null;
  };
  const next = s.teamPending.slice(0, 5);
  const links = [
    ["Drive folder", project.driveFolderUrl],
    ["Assets folder", project.assetsFolderUrl],
    ["Onboarding worksheet", project.worksheetUrl],
  ].filter((l): l is [string, string] => Boolean(l[1]));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={STAGE_TONE[s.stage.key]}>{s.stage.label}</Badge>
        <span className="text-muted">{[project.name, funnelName].filter(Boolean).join(" · ")}</span>
        <StatusSelect value={project.status} statuses={PROJECT_STATUSES.map((x) => ({ value: x.value, label: x.label }))} onChange={setProjectStatusAction.bind(null, agencyId, project.subAccountId, project.id)} />
        <Link href={`/s/${project.subAccountId}/dashboard/project?project=${project.id}`} className={buttonClass("secondary", "sm", "ml-auto")}>Open full project</Link>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Fact label="Progress" value={`${s.percent}% · ${s.done}/${s.total}`} />
        <Fact label="Manager" value={project.operatorName ?? "Nobody yet"} />
        <Fact
          label={s.overdue ? "Overdue" : s.nextDue?.kind === "submit" ? "Send for approval by" : "Next due"}
          value={s.nextDue ? `${formatProjectDate(s.nextDue.date)}` : "—"}
          hint={s.nextDue?.phase}
          danger={s.overdue}
        />
      </div>

      <section aria-label="Next steps">
        <h3 className="mb-1.5 text-sm font-semibold text-ink">Next steps for the team</h3>
        {next.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line text-sm">
            {next.map((t) => (
              <li key={t.id} className="flex items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-ink">{t.name}</span>
                <span className="shrink-0 text-xs text-muted">{who(t.assigneeId) ?? "Unassigned"}</span>
              </li>
            ))}
            {s.teamPending.length > next.length ? <li className="px-3 py-2 text-xs text-muted">and {s.teamPending.length - next.length} more on the board below</li> : null}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nothing for the team right now.</p>
        )}
      </section>

      <section aria-label="Waiting on client">
        <h3 className="mb-1.5 text-sm font-semibold text-ink">Waiting on the client {s.clientPending.length ? <span className="font-normal text-muted">({s.clientPending.length})</span> : null}</h3>
        {s.clientPending.length ? (
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink">
            {s.clientPending.slice(0, 8).map((t) => <li key={t.id}>{t.name}</li>)}
            {s.clientPending.length > 8 ? <li className="list-none text-xs text-muted">and {s.clientPending.length - 8} more</li> : null}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nothing: the client is all caught up.</p>
        )}
      </section>

      {links.length ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {links.map(([label, url]) => (
            <a key={label} href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
              {label} <ExternalLink className="size-3.5" />
            </a>
          ))}
        </div>
      ) : null}

      <section aria-label="Tasks">
        <h3 className="mb-1.5 text-sm font-semibold text-ink">Tasks</h3>
        <ProjectBoard
          key={project.id}
          phases={project.phases}
          canEdit
          sequential={Boolean(project.funnelType)}
          onOp={agencyBoardAction.bind(null, agencyId, project.subAccountId, project.id)}
          team={team}
        />
      </section>
    </div>
  );
}

function Fact({ label, value, hint, danger }: { label: string; value: string; hint?: string; danger?: boolean }) {
  return (
    <div className="rounded-lg border border-line px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className={danger ? "truncate text-sm font-medium text-danger" : "truncate text-sm font-medium text-ink"}>{value}</p>
      {hint ? <p className="truncate text-xs text-muted">{hint}</p> : null}
    </div>
  );
}
