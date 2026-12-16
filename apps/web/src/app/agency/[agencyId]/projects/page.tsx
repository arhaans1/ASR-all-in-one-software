import { funnelTypeChoices, funnelTypeName, getProject, listAgencyFunnelTypes, listAgencyTeam, listProjects, listSubAccounts, type ProjectStatus } from "@asr/core";
import { ArrowLeft, FolderKanban } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { FormDialog } from "@/components/form-dialog";
import { ProjectFields } from "@/components/projects/fields";
import { Avatar, Card, EmptyState, PageHeader, SelectField } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireAgencySection } from "@/lib/session";
import { createAgencyProjectAction } from "./actions";
import { ProjectPeek } from "./peek";

export const metadata = { title: "Projects" };

/** The rail's groups, top to bottom. Archived projects aren't listed; Closed starts folded. */
const GROUPS: { key: string; label: string; statuses: readonly ProjectStatus[]; dot: string; folded?: boolean }[] = [
  { key: "active", label: "Active", statuses: ["onboarding", "in_progress", "pending_approval", "ready_to_launch"], dot: "bg-brand" },
  { key: "launched", label: "Launched", statuses: ["launched"], dot: "bg-success" },
  { key: "paused", label: "Paused", statuses: ["on_hold"], dot: "bg-warning" },
  { key: "closed", label: "Closed", statuses: ["closed"], dot: "bg-muted", folded: true },
];

/**
 * Every client's project in one split view (docs/PROJECTS.md "Agency Projects page"): the clients on the left, grouped by
 * status, and the chosen client's project on the right with its tasks and who each is assigned to. Assigned team tasks
 * also show on that person's My board. On a phone the list and the project take turns.
 */
export default async function AgencyProjects({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ open?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgencySection(agencyId, "projects");
  const { all, subs, team, opened, types } = await asUser(async (tx) => {
    const [all, subs, team, { types }] = await Promise.all([listProjects(tx, { agencyId }), listSubAccounts(tx, agencyId), listAgencyTeam(tx, agencyId), listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })]);
    const listed = all.filter((p) => p.status !== "archived");
    // A link may open any project (an archived one too); without one the first listed project opens on a wide screen.
    const pick = all.find((p) => p.id === sp.open) ?? listed[0];
    const opened = pick ? await getProject(tx, pick.subAccountId, pick.id) : null;
    return { all, subs, team, opened, types };
  });
  const chosen = Boolean(sp.open && opened?.id === sp.open);
  const base = `/agency/${agencyId}/projects`;
  const listed = all.filter((p) => p.status !== "archived");
  // Clients with more than one listed project show the project's name too.
  const perClient = new Map<string, number>();
  for (const p of listed) perClient.set(p.subAccountId, (perClient.get(p.subAccountId) ?? 0) + 1);
  const byName = (a: { subAccountName: string; name: string }, b: { subAccountName: string; name: string }) => a.subAccountName.localeCompare(b.subAccountName) || a.name.localeCompare(b.name);
  const groups = GROUPS.map((g) => ({ ...g, rows: listed.filter((p) => g.statuses.includes(p.status as ProjectStatus)).sort(byName) }));
  const active = listed.filter((p) => groups[0]!.statuses.includes(p.status as ProjectStatus) || p.status === "launched");

  return (
    <>
      <PageHeader
        title="Projects"
        description="Every client's project: where it stands, who each task is assigned to, and what's due next."
        actions={
          subs.length ? (
            <FormDialog trigger="+ New project" title="New project" description="Pick the client account; phases and tasks are listed from the template. You can change everything afterwards." action={createAgencyProjectAction.bind(null, agencyId)} submitLabel="Create project" wide>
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
      <div className={cn("mb-6 grid-cols-2 gap-3 lg:grid lg:grid-cols-4", chosen ? "hidden" : "grid")}>
        <StatTile label="Active projects" value={String(active.length)} />
        <StatTile label="In onboarding" value={String(active.filter((p) => p.progress.stage.key === "onboarding").length)} />
        <StatTile label="Pending client approval" value={String(active.filter((p) => p.status === "pending_approval" || p.progress.stage.key === "pending_approval").length)} />
        <StatTile label="Overdue" value={String(active.filter((p) => p.progress.overdue).length)} hint="A phase is past its due date" />
      </div>
      {listed.length || opened ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
          <nav aria-label="Clients" className={cn("lg:sticky lg:top-4 lg:block lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto", chosen && "hidden")}>
            <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted">Clients</h2>
            <div className="space-y-4">
              {groups.map((g) => {
                if (!g.rows.length) return null;
                const items = (
                  <ul className="mt-1 space-y-0.5">
                    {g.rows.map((p) => {
                      const current = opened?.id === p.id;
                      return (
                        <li key={p.id}>
                          <Link
                            href={`${base}?open=${p.id}`}
                            scroll={false}
                            aria-current={current ? "true" : undefined}
                            className={cn("flex items-center gap-2.5 rounded-lg px-2 py-1.5", current ? "bg-brand-soft" : "hover:bg-surface-muted")}
                          >
                            <Avatar name={p.subAccountName} size="sm" />
                            <span className="min-w-0 flex-1">
                              <span className={cn("block truncate text-sm", current ? "font-semibold text-ink" : "font-medium text-ink")}>{p.subAccountName}</span>
                              {(perClient.get(p.subAccountId) ?? 0) > 1 ? <span className="block truncate text-xs text-muted">{p.name}</span> : null}
                            </span>
                            {p.progress.overdue ? <span className="text-xs font-medium text-danger">Overdue</span> : null}
                            <span className={cn("size-2 shrink-0 rounded-full", g.dot)} title={g.label} aria-hidden />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                );
                return g.folded ? (
                  <details key={g.key} className="group">
                    <summary className="cursor-pointer list-none px-1 text-xs font-semibold text-muted hover:text-ink">
                      <span className="inline-block transition-transform group-open:rotate-90">›</span> {g.label} <span className="font-normal">({g.rows.length})</span>
                    </summary>
                    {items}
                  </details>
                ) : (
                  <section key={g.key} aria-label={g.label}>
                    <h3 className="px-1 text-xs font-semibold text-muted">
                      {g.label} <span className="font-normal">({g.rows.length})</span>
                    </h3>
                    {items}
                  </section>
                );
              })}
            </div>
          </nav>
          {opened ? (
            <div className={cn("min-w-0 lg:block", chosen ? "block" : "hidden")}>
              <Link href={base} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink lg:hidden">
                <ArrowLeft className="size-4" /> Clients
              </Link>
              <Card className="p-4 sm:p-5">
                <h2 className="mb-3 text-lg font-semibold text-ink">{opened.subAccountName}</h2>
                <ProjectPeek agencyId={agencyId} project={opened} team={team} funnelName={funnelTypeName(types, opened.funnelType)} />
              </Card>
            </div>
          ) : null}
        </div>
      ) : (
        <EmptyState icon={FolderKanban} title="No projects yet">
          A managed client account gets its project when it's created. Press “New project” to start one for an existing account.
        </EmptyState>
      )}
    </>
  );
}
