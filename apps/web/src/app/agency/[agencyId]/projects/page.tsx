import { ACTIVE_PROJECT_STATUSES, funnelLabel, listProjects, projectStatusLabel } from "@asr/core";
import { formatProjectDate } from "@asr/core/project-progress";
import { FolderKanban } from "lucide-react";
import Link from "next/link";
import { StatTile } from "@/components/charts";
import { STAGE_TONE } from "@/components/projects/stage";
import { Badge, EmptyState, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Projects" };

const VIEWS = [
  { key: "active", label: "Active" },
  { key: "on_hold", label: "On hold" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
] as const;

/** Every client's project in one place: what stage it's in, who is waiting on whom, what's due. */
export default async function AgencyProjects({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ view?: string; mine?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgency(agencyId);
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "active";
  const mine = sp.mine === "1";
  const all = await asUser((tx) => listProjects(tx, { agencyId }));
  const inView = all.filter((p) => (view === "all" ? true : view === "active" ? ACTIVE_PROJECT_STATUSES.includes(p.status) : p.status === view));
  const rows = (mine ? inView.filter((p) => p.operatorId === ctx.userId) : inView).sort(
    (a, b) => Number(b.progress.overdue) - Number(a.progress.overdue) || (a.progress.nextDue?.date ?? "9").localeCompare(b.progress.nextDue?.date ?? "9"),
  );
  const active = all.filter((p) => ACTIVE_PROJECT_STATUSES.includes(p.status));
  const href = (v: string, m: boolean) => `?view=${v}${m ? "&mine=1" : ""}`;

  return (
    <>
      <PageHeader title="Projects" description="Every client's project: where it stands, who it's waiting on, and what's due next." />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Active projects" value={String(active.length)} />
        <StatTile label="In onboarding" value={String(active.filter((p) => p.progress.stage.key === "onboarding").length)} />
        <StatTile label="Pending client approval" value={String(active.filter((p) => p.progress.stage.key === "pending_approval").length)} />
        <StatTile label="Overdue" value={String(active.filter((p) => p.progress.overdue).length)} hint="A phase is past its due date" />
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Status" className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
          {VIEWS.map((v) => (
            <Link key={v.key} href={href(v.key, mine)} aria-current={view === v.key ? "page" : undefined} className={cn("rounded-md px-3 py-1", view === v.key ? "bg-brand text-white" : "text-muted hover:text-ink")}>
              {v.label}
            </Link>
          ))}
        </nav>
        <Link href={href(view, !mine)} className={cn("rounded-lg border px-3 py-1.5 text-sm", mine ? "border-brand bg-brand-soft text-brand" : "border-line bg-surface text-muted hover:text-ink")}>
          {mine ? "✓ " : ""}Managed by me
        </Link>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={FolderKanban} title={all.length ? "Nothing in this view" : "No projects yet"}>
          {all.length ? "Try another status, or turn off “Managed by me”." : "Open a client account and start a project from a VSL, Webinar or CAM template."}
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
