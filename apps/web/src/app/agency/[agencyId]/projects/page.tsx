import { ACTIVE_PROJECT_STATUSES, funnelTypeChoices, funnelTypeName, getProject, listAgencyFunnelTypes, listAgencyTeam, listProjects, listSubAccounts, projectStatusLabel } from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { FolderKanban, KanbanSquare, PanelLeft, Table2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { FormDialog } from "@/components/form-dialog";
import { ProjectFields } from "@/components/projects/fields";
import { STAGE_TONE } from "@/components/projects/stage";
import { Badge, Card, EmptyState, PageHeader, SelectField, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireAgency } from "@/lib/session";
import { createAgencyProjectAction } from "./actions";
import { AssigneeFilter } from "./assignee-filter";
import { ProjectsBoard } from "./board";
import { ProjectPeek } from "./peek";
import { PeekSheet } from "./peek-sheet";

export const metadata = { title: "Projects" };

const VIEWS = [
  { key: "active", label: "Active" },
  { key: "launched", label: "Launched" },
  { key: "on_hold", label: "On hold" },
  { key: "closed", label: "Closed" },
  { key: "archived", label: "Archived" },
  { key: "all", label: "All" },
] as const;

const LAYOUTS = [
  { key: "table", label: "Table", icon: Table2 },
  { key: "board", label: "Board", icon: KanbanSquare },
  { key: "operator", label: "Operator", icon: PanelLeft },
] as const;
type Layout = (typeof LAYOUTS)[number]["key"];

/** Every client's project in one place: what stage it's in, who is waiting on whom, what's due. */
export default async function AgencyProjects({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ view?: string; mine?: string; layout?: string; assignee?: string; open?: string; who?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgency(agencyId);
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "active";
  const mine = sp.mine === "1";
  const layout: Layout = LAYOUTS.find((l) => l.key === sp.layout)?.key ?? "table";
  const board = layout === "board";
  const operator = layout === "operator";
  const everyone = sp.who === "all";
  // Operator layout: the left list is my clients (I manage the project or have open tasks on it), or every active project.
  const isMine = (p: { operatorId: string | null; assigneeIds: string[] }) => p.operatorId === ctx.userId || p.assigneeIds.includes(ctx.userId);
  const { all, subs, team, myList, opened, types } = await asUser(async (tx) => {
    const [all, subs, team, { types }] = await Promise.all([listProjects(tx, { agencyId }), listSubAccounts(tx, agencyId), listAgencyTeam(tx, agencyId), listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })]);
    const myList = all.filter((p) => ACTIVE_PROJECT_STATUSES.includes(p.status) && (everyone || isMine(p)));
    const pick = all.find((p) => p.id === sp.open) ?? (operator ? myList[0] : undefined);
    const opened = pick ? await getProject(tx, pick.subAccountId, pick.id) : null;
    return { all, subs, team, myList, opened, types };
  });
  // The board shows every status but Archived; the table shows the chosen tab ("All" leaves out Archived too).
  const inView = all.filter((p) =>
    board ? p.status !== "archived" : view === "all" ? p.status !== "archived" : view === "active" ? ACTIVE_PROJECT_STATUSES.includes(p.status) : p.status === view,
  );
  const assignee = team.some((m) => m.userId === sp.assignee) ? sp.assignee! : "";
  const rows = inView.filter((p) => (!mine || p.operatorId === ctx.userId) && (!assignee || p.assigneeIds.includes(assignee))).sort(
    (a, b) => Number(b.progress.overdue) - Number(a.progress.overdue) || (a.progress.nextDue?.date ?? "9").localeCompare(b.progress.nextDue?.date ?? "9"),
  );
  const active = all.filter((p) => ACTIVE_PROJECT_STATUSES.includes(p.status));
  const link = (o: { view?: string; mine?: boolean; layout?: Layout; open?: string | null; who?: boolean } = {}) => {
    const q = new URLSearchParams({ view: o.view ?? view });
    if (o.mine ?? mine) q.set("mine", "1");
    const l = o.layout ?? layout;
    if (l !== "table") q.set("layout", l);
    if (assignee) q.set("assignee", assignee);
    if (o.who ?? everyone) q.set("who", "all");
    if (o.open) q.set("open", o.open);
    return `?${q.toString()}`;
  };
  const href = (v: string, m: boolean, l: Layout = layout) => link({ view: v, mine: m, layout: l });
  const peekBase = `${link()}&open=`;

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
                <ProjectFields operators={team} templates={funnelTypeChoices(types)} defaults={{ operatorId: ctx.userId }} />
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
        ) : operator ? (
          <nav aria-label="Whose clients" className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
            {([[false, "My clients"], [true, "Everyone's"]] as const).map(([w, label]) => (
              <Link key={label} href={link({ who: w, open: null })} aria-current={everyone === w ? "page" : undefined} className={cn("rounded-md px-3 py-1", everyone === w ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
                {label}
              </Link>
            ))}
          </nav>
        ) : (
          <nav aria-label="Status" className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-0.5 text-sm">
            {VIEWS.map((v) => (
              <Link key={v.key} href={href(v.key, mine)} aria-current={view === v.key ? "page" : undefined} className={cn("rounded-md px-3 py-1", view === v.key ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
                {v.label}
              </Link>
            ))}
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {team.length > 1 && !operator ? <AssigneeFilter team={team} value={assignee} /> : null}
          {operator ? null : <Link href={href(view, !mine)} className={cn("rounded-lg border px-3 py-1.5 text-sm", mine ? "border-brand bg-brand-soft text-brand" : "border-line bg-surface text-muted hover:text-ink")}>
            {mine ? "✓ " : ""}Managed by me
          </Link>}
          <nav aria-label="Layout" className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
            {LAYOUTS.map(({ key, label, icon: Icon }) => (
              <Link key={key} href={href(view, mine, key)} aria-current={layout === key ? "page" : undefined} className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1", layout === key ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
                <Icon className="size-4" /> {label}
              </Link>
            ))}
          </nav>
        </div>
      </div>
      {operator ? (
        myList.length ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
            <nav aria-label={everyone ? "Active projects" : "My clients"} className="space-y-1 lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
              {myList.map((p) => {
                const current = opened?.id === p.id;
                return (
                  <Link
                    key={p.id}
                    href={link({ open: p.id })}
                    scroll={false}
                    aria-current={current ? "true" : undefined}
                    className={cn("block rounded-lg border px-3 py-2", current ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-brand/50")}
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{p.subAccountName}</span>
                      <span className="text-xs tabular-nums text-muted">{p.progress.percent}%</span>
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                      <span className="truncate">{p.progress.stage.label}</span>
                      {p.progress.clientPending ? <span>{p.progress.clientPending} with client</span> : null}
                      {p.progress.overdue ? <span className="font-medium text-danger">Overdue</span> : null}
                    </span>
                  </Link>
                );
              })}
            </nav>
            {opened ? (
              <Card className="p-4 sm:p-5">
                <h2 className="mb-3 text-lg font-semibold text-ink">{opened.subAccountName}</h2>
                <ProjectPeek agencyId={agencyId} project={opened} team={team} funnelName={funnelTypeName(types, opened.funnelType)} />
              </Card>
            ) : null}
          </div>
        ) : (
          <EmptyState icon={FolderKanban} title={everyone ? "No active projects" : "No clients on your plate"}>
            {everyone ? "Press “New project” to start one." : "Projects you manage, or where a task is assigned to you, show here. Switch to “Everyone's” to see all active projects."}
          </EmptyState>
        )
      ) : board && all.length ? (
        <ProjectsBoard
          agencyId={agencyId}
          peekBase={peekBase}
          projects={rows.map((p) => ({
            id: p.id,
            subAccountId: p.subAccountId,
            clientName: p.subAccountName,
            name: p.name,
            funnel: funnelTypeName(types, p.funnelType),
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
                    <Link href={`${peekBase}${p.id}`} scroll={false} className="font-medium text-ink hover:underline">{p.subAccountName}</Link>
                    <p className="text-xs text-muted">{[p.name, funnelTypeName(types, p.funnelType), projectStatusLabel(p.status)].filter(Boolean).join(" · ")}</p>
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
      {opened && !operator ? (
        <PeekSheet title={opened.subAccountName} description={opened.name} closeHref={link()}>
          <ProjectPeek agencyId={agencyId} project={opened} team={team} funnelName={funnelTypeName(types, opened.funnelType)} />
        </PeekSheet>
      ) : null}
    </>
  );
}
