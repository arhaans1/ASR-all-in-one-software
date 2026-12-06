import { ACTIVE_PROJECT_STATUSES, funnelLabel, listAgencyTeam, listProjects, listSubAccounts, projectStatusLabel } from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { FolderKanban, KanbanSquare, Table2 } from "lucide-react";
import Link from "next/link";
import { StatTile } from "@/components/charts";
import { FormDialog } from "@/components/form-dialog";
import { ProjectFields } from "@/components/projects/fields";
import { STAGE_TONE } from "@/components/projects/stage";
import { Badge, EmptyState, PageHeader, SelectField, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireAgency } from "@/lib/session";
import { createAgencyProjectAction } from "./actions";
import { AssigneeFilter } from "./assignee-filter";
import { ProjectsBoard } from "./board";

export const metadata = { title: "Projects" };

const VIEWS = [
  { key: "active", label: "Active" },
  { key: "launched", label: "Launched" },
  { key: "on_hold", label: "On hold" },
  { key: "closed", label: "Closed" },
  { key: "archived", label: "Archived" },
  { key: "all", label: "All" },
] as const;

/** Every client's project in one place: what stage it's in, who is waiting on whom, what's due. */
export default async function AgencyProjects({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ view?: string; mine?: string; layout?: string; assignee?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgency(agencyId);
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "active";
  const mine = sp.mine === "1";
  const board = sp.layout === "board";
  const [all, subs, team] = await asUser((tx) => Promise.all([listProjects(tx, { agencyId }), listSubAccounts(tx, agencyId), listAgencyTeam(tx, agencyId)]));
  // The board shows every status but Archived; the table shows the chosen tab ("All" leaves out Archived too).
  const inView = all.filter((p) =>
    board ? p.status !== "archived" : view === "all" ? p.status !== "archived" : view === "active" ? ACTIVE_PROJECT_STATUSES.includes(p.status) : p.status === view,
  );
  const assignee = team.some((m) => m.userId === sp.assignee) ? sp.assignee! : "";
  const rows = inView.filter((p) => (!mine || p.operatorId === ctx.userId) && (!assignee || p.assigneeIds.includes(assignee))).sort(
    (a, b) => Number(b.progress.overdue) - Number(a.progress.overdue) || (a.progress.nextDue?.date ?? "9").localeCompare(b.progress.nextDue?.date ?? "9"),
  );
  const active = all.filter((p) => ACTIVE_PROJECT_STATUSES.includes(p.status));
  const href = (v: string, m: boolean, b = board) => `?view=${v}${m ? "&mine=1" : ""}${b ? "&layout=board" : ""}${assignee ? `&assignee=${assignee}` : ""}`;

  return (
    <>
      <PageHeader
        title="Projects"
        description="Every client's project: where it stands, who it's waiting on, and what's due next."
        actions={
          subs.length ? (
            <FormDialog trigger="New project" title="New project" description="Pick the client account; phases and tasks are listed from the template. You can change everything afterwards." action={createAgencyProjectAction.bind(null, agencyId)} submitLabel="Create project" wide>
              <div className="space-y-4">
                <SelectField label="Client account" name="subAccountId" required defaultValue="">
                  <option value="" disabled>Pick a client account</option>
                  {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
                <ProjectFields operators={team} withTemplate defaults={{ operatorId: ctx.userId }} />
              </div>
            </FormDialog>
          ) : null
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Active projects" value={String(active.length)} />
        <StatTile label="In onboarding" value={String(active.filter((p) => p.progress.stage.key === "onboarding").length)} />
        <StatTile label="Pending client approval" value={String(active.filter((p) => p.status === "pending_approval" || p.progress.stage.key === "pending_approval").length)} />
        <StatTile label="Overdue" value={String(active.filter((p) => p.progress.overdue).length)} hint="A phase is past its due date" />
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {board ? (
          <p className="text-sm text-muted">Drag a card to another column to change its status. Archived projects are in the table's Archived tab.</p>
        ) : (
          <nav aria-label="Status" className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-0.5 text-sm">
            {VIEWS.map((v) => (
              <Link key={v.key} href={href(v.key, mine)} aria-current={view === v.key ? "page" : undefined} className={cn("rounded-md px-3 py-1", view === v.key ? "bg-brand text-white" : "text-muted hover:text-ink")}>
                {v.label}
              </Link>
            ))}
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {team.length > 1 ? <AssigneeFilter team={team} value={assignee} /> : null}
          <Link href={href(view, !mine)} className={cn("rounded-lg border px-3 py-1.5 text-sm", mine ? "border-brand bg-brand-soft text-brand" : "border-line bg-surface text-muted hover:text-ink")}>
            {mine ? "✓ " : ""}Managed by me
          </Link>
          <nav aria-label="Layout" className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
            {(
              [
                [false, "Table", Table2],
                [true, "Board", KanbanSquare],
              ] as const
            ).map(([b, label, Icon]) => (
              <Link key={label} href={href(view, mine, b)} aria-current={board === b ? "page" : undefined} className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1", board === b ? "bg-brand text-white" : "text-muted hover:text-ink")}>
                <Icon className="size-4" /> {label}
              </Link>
            ))}
          </nav>
        </div>
      </div>
      {board && all.length ? (
        <ProjectsBoard
          agencyId={agencyId}
          projects={rows.map((p) => ({
            id: p.id,
            subAccountId: p.subAccountId,
            clientName: p.subAccountName,
            name: p.name,
            funnel: funnelLabel(p.funnelType),
            status: p.status,
            stageLabel: p.progress.stage.label,
            stageTone: STAGE_TONE[p.progress.stage.key],
            percent: p.progress.percent,
            clientPending: p.progress.clientPending,
            overdue: p.progress.overdue,
            nextDue: p.progress.nextDue ? formatProjectDate(p.progress.nextDue.date) : null,
            manager: p.operatorName,
          }))}
        />
      ) : rows.length === 0 ? (
        <EmptyState icon={FolderKanban} title={all.length ? "Nothing in this view" : "No projects yet"}>
          {all.length ? "Try another status, or clear “Managed by me” and the assignee filter." : "Press “New project”, pick a client account and start from a VSL, Webinar or CAM template."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client · project</th>
                <th className={table.th}>Stage</th>
                <th className={table.th}>Progress</th>
                <th className={table.th}>Waiting on client</th>
                <th className={table.th}>Next due</th>
                <th className={table.th}>Manager</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${p.subAccountId}/projects/${p.id}`} className="font-medium text-ink hover:underline">{p.subAccountName}</Link>
                    <p className="text-xs text-muted">{[p.name, funnelLabel(p.funnelType), projectStatusLabel(p.status)].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className={table.td}>
                    <Badge tone={STAGE_TONE[p.progress.stage.key]}>{p.progress.stage.label}</Badge>
                    {p.progress.currentPhase ? <p className="mt-1 text-xs text-muted">{p.progress.currentPhase}</p> : null}
                  </td>
                  <td className={table.td}>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${p.progress.percent}%` }} /></div>
                      <span className="text-xs tabular-nums text-muted">{p.progress.percent}%</span>
                    </div>
                  </td>
                  <td className={`${table.td} tabular-nums`}>{p.progress.clientPending || "—"}</td>
                  <td className={cn(table.td, p.progress.overdue && "font-medium text-danger")}>
                    {p.progress.nextDue ? `${p.progress.overdue ? "Overdue · " : ""}${formatProjectDate(p.progress.nextDue.date)}` : "—"}
                    {p.progress.nextDue ? <p className="text-xs font-normal text-muted">{p.progress.nextDue.phase}</p> : null}
                  </td>
                  <td className={table.td}>{p.operatorName ?? <span className="text-muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
