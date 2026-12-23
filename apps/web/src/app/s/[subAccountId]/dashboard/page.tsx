import {
  buildUpdates,
  isOnboardingTask,
  clientReportParallel,
  countUnread,
  markUpdatesRead,
  updatesReadAt,
  dashboardAppointments,
  dashboardConversations,
  dashboardDeals,
  dashboardLeads,
  dashboardSlots,
  dashboardTasks,
  dateRangeQuery,
  pickedDates,
  visibleModules,
  type DashboardWidget,
} from "@asr/core";
import { ArrowRight, LayoutDashboard } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { StatTile } from "@/components/charts";
import { DateRangePicker } from "@/components/date-range-picker";
import { reportDates, type DateSearch } from "@/lib/report-dates";
import { ProjectPulse } from "@/components/dashboard/project-pulse";
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  formatMoney,
} from "@/components/ui";
import { dashboardTabs, isClientView, loadWorkspace } from "@/lib/dashboard-tabs";
import { asUser, getShellData, requireSubAccount, startLoading } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { CustomizeDashboard } from "./customize";
import { ReportView } from "../reporting/custom/report-view";
import { dashboardReports, describeReport, runCustomReport, type CustomReportResult, type SavedCustomReport } from "@asr/core";

export const metadata = { title: "Dashboard" };
const num = (v: number) => v.toLocaleString("en-IN");
// Whole rupees, as the Payments, Deals and Revenue pages show them ("₹0", not "₹0.00").
const rupees = (v: number) => formatMoney(v, "INR");

/** GHL's home screen: today's work and the account's numbers, as widgets each person arranges (docs/REPORTING.md "Dashboard"). */
export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<DateSearch>;
}) {
  const { subAccountId } = await params;
  // The dates of the numbers widget.
  const dates = await reportDates(subAccountId, await searchParams);
  const [ctx, shell] = await Promise.all([
    requireSubAccount(subAccountId),
    getShellData(),
  ]);
  const modules = visibleModules(ctx.level, ctx.modules).map(
    (m) => m.key as string,
  );
  // Opening an account links here directly (lib/account-home.ts), so this says what /s/<id> used to.
  if (!modules.length) return <EmptyState title="Nothing here yet">Ask your account admin to give you access to a module.</EmptyState>;
  const slots = dashboardSlots(shell.prefs.dashboard, modules);
  const shown = new Set(slots.filter((s) => s.shown).map((s) => s.key));
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const base = `/s/${subAccountId}`;
  // Saved custom reports the person pinned (docs/REPORTING.md "On your dashboard"), counted now as them (RLS).
  // Started here and awaited at the end, with the widgets, instead of before them: neither needs the other.
  const pinnedLoad = startLoading<{ report: SavedCustomReport; result: CustomReportResult | null }[]>(
    modules.includes("reporting")
      ? asUser(async (tx) => {
          const out: { report: SavedCustomReport; result: CustomReportResult | null }[] = [];
          for (const report of await dashboardReports(tx, subAccountId, shell.prefs)) {
            out.push({ report, result: await runCustomReport(tx, subAccountId, report.definition).catch(() => null) });
          }
          return out;
        })
      : Promise.resolve([]),
  );
  const when = <T,>(key: DashboardWidget, load: () => Promise<T>) =>
    shown.has(key) ? load() : Promise.resolve(null);
  // Each widget is its own read as the signed-in person (row-level security), side by side.
  const widgetsLoad = startLoading(
    Promise.all([
      when("numbers", () => clientReportParallel(asUser, subAccountId, dates)),
      when("tasks", () =>
        asUser((tx) => dashboardTasks(tx, subAccountId, ctx.userId)),
      ),
      when("appointments", () =>
        asUser((tx) => dashboardAppointments(tx, subAccountId)),
      ),
      when("conversations", () =>
        asUser((tx) => dashboardConversations(tx, subAccountId)),
      ),
      when("deals", () => asUser((tx) => dashboardDeals(tx, subAccountId))),
      when("leads", () => asUser((tx) => dashboardLeads(tx, subAccountId))),
    ]),
  );
  // The project at a glance (docs/ONBOARDING-REVAMP.md §2), for people with Client onboarding or Projects.
  const ws = dashboardTabs(ctx).includes("project")
    ? await loadWorkspace(subAccountId)
    : null;
  const client = isClientView(ctx);
  // While the Project overview is locked for the client, their updates cover onboarding only (no team work yet).
  const updates = ws?.project
    ? buildUpdates(
        client && ws.locked
          ? ws.project.phases.map((p) => ({ ...p, tasks: p.tasks.filter(isOnboardingTask) }))
          : ws.project.phases,
        { createdAt: ws.project.createdAt },
      )
    : [];
  const readAt = ws?.project
    ? await asUser((tx) => updatesReadAt(tx, ws.project!.id, ctx.userId))
    : null;
  // Only the client's own visits mark updates read (the team can look without changing that).
  if (ws?.project && client && countUnread(updates, readAt) > 0)
    await asUser((tx) =>
      markUpdatesRead(
        tx,
        { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId },
        ws.project!.id,
      ),
    );
  const [pinned, [report, tasks, appointments, conversations, deals, leads]] =
    await Promise.all([pinnedLoad(), widgetsLoad()]);

  const more = (href: string, label: string) => (
    <Link
      href={href}
      className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand"
    >
      {label}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
  const empty = (text: string) => <p className="text-sm text-muted">{text}</p>;
  const row = (
    key: string,
    href: string,
    title: ReactNode,
    sub: ReactNode,
    right?: ReactNode,
  ) => (
    <li key={key}>
      <Link
        href={href}
        className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 hover:bg-surface-muted"
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-ink">
            {title}
          </span>
          <span className="block truncate text-xs text-muted">{sub}</span>
        </span>
        {right ? (
          <span className="shrink-0 text-xs text-muted">{right}</span>
        ) : null}
      </Link>
    </li>
  );

  const widgets: Record<DashboardWidget, () => ReactNode> = {
    numbers: () => {
      if (!report) return null;
      const k = report.kpis;
      const currency = k.revenue?.currency ?? "INR";
      return (
        <Card
          key="numbers"
          className="lg:col-span-2"
          data-dashboard-widget="numbers"
        >
          <CardHeader
            title="Your numbers"
            actions={
              <span className="flex flex-wrap items-center justify-end gap-3">
                <DateRangePicker value={pickedDates(dates)} size="sm" />
                {more(`${base}/reporting?${dateRangeQuery(dates)}`, "Reporting")}
              </span>
            }
          />
          <CardBody>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile
                label="New leads"
                value={num(k.newContacts)}
                current={k.newContacts}
                previous={report.previous.newContacts}
              />
              <StatTile
                label="Appointments booked"
                value={num(k.appointmentsBooked)}
              />
              <StatTile
                label="Sales"
                value={num(k.ordersPaid)}
                current={k.ordersPaid}
                previous={report.previous.ordersPaid}
              />
              <StatTile
                label="Revenue"
                value={formatMoney((k.revenue?.amount ?? 0) / 100, currency)}
                current={k.revenue?.amount ?? 0}
                previous={report.previous.revenue}
              />
            </div>
          </CardBody>
        </Card>
      );
    },
    tasks: () =>
      tasks && (
        <Card key="tasks" data-dashboard-widget="tasks">
          <CardHeader
            title="My tasks"
            description={`${num(tasks.counts.open)} open · ${num(tasks.counts.today)} due today${tasks.counts.overdue ? ` · ${num(tasks.counts.overdue)} overdue` : ""}`}
            actions={more(`${base}/contacts/tasks`, "All tasks")}
          />
          <CardBody>
            {tasks.next.length === 0 ? (
              empty("Nothing to do. Tasks given to you show here.")
            ) : (
              <ul className="-mx-2">
                {tasks.next.map((t) =>
                  row(
                    t.id,
                    t.contactId && t.contactName
                      ? `${base}/contacts/${t.contactId}`
                      : `${base}/contacts/tasks`,
                    t.title,
                    t.contactName ?? "No contact",
                    t.dueAt ? (
                      <span
                        className={
                          t.dueAt < new Date() ? "text-danger" : undefined
                        }
                      >
                        {zoneTime(t.dueAt, tz, SHORT_TIME)}
                      </span>
                    ) : (
                      "No date"
                    ),
                  ),
                )}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
    appointments: () =>
      appointments && (
        <Card key="appointments" data-dashboard-widget="appointments">
          <CardHeader
            title="Upcoming appointments"
            description={`${num(appointments.total)} in the next 7 days`}
            actions={more(`${base}/calendars`, "Calendars")}
          />
          <CardBody>
            {appointments.next.length === 0 ? (
              empty("No appointments in the next 7 days.")
            ) : (
              <ul className="-mx-2">
                {appointments.next.map((a) =>
                  row(
                    a.id,
                    a.contactId
                      ? `${base}/contacts/${a.contactId}`
                      : `${base}/calendars`,
                    a.contactName ?? "Blocked time",
                    [a.calendarName, a.assignedName]
                      .filter(Boolean)
                      .join(" · "),
                    zoneTime(a.startsAt, tz, SHORT_TIME),
                  ),
                )}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
    conversations: () =>
      conversations && (
        <Card key="conversations" data-dashboard-widget="conversations">
          <CardHeader
            title="Unread conversations"
            description={`${num(conversations.total)} waiting for a reply`}
            actions={more(`${base}/conversations?f=unread`, "Inbox")}
          />
          <CardBody>
            {conversations.latest.length === 0 ? (
              empty("You're all caught up.")
            ) : (
              <ul className="-mx-2">
                {conversations.latest.map((c) =>
                  row(
                    c.id,
                    `${base}/conversations?f=unread&c=${c.id}`,
                    c.contactName,
                    c.preview ?? "",
                    <Badge tone="brand">{num(c.unreadCount)}</Badge>,
                  ),
                )}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
    deals: () =>
      deals && (
        <Card key="deals" data-dashboard-widget="deals">
          <CardHeader
            title="Open deals"
            description={`${num(deals.open)} open worth ${rupees(deals.openValue)} · ${num(deals.wonThisMonth)} won this month (${rupees(deals.wonValueThisMonth)})`}
            actions={more(`${base}/opportunities`, "Deals")}
          />
          <CardBody>
            {deals.pipelines.length === 0 ? (
              empty("No open deals.")
            ) : (
              <ul className="-mx-2">
                {deals.pipelines.map((p) =>
                  row(
                    p.id,
                    `${base}/opportunities?pipeline=${p.id}`,
                    p.name,
                    `${num(p.deals)} ${p.deals === 1 ? "deal" : "deals"}`,
                    rupees(p.value),
                  ),
                )}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
    leads: () =>
      leads && (
        <Card key="leads" data-dashboard-widget="leads">
          <CardHeader
            title="Newest contacts"
            description={`${num(leads.today)} added today`}
            actions={more(`${base}/contacts`, "Contacts")}
          />
          <CardBody>
            {leads.latest.length === 0 ? (
              empty("No contacts yet.")
            ) : (
              <ul className="-mx-2">
                {leads.latest.map((l) =>
                  row(
                    l.id,
                    `${base}/contacts/${l.id}`,
                    l.name,
                    l.source ?? "Added by the team",
                    zoneTime(l.createdAt, tz, SHORT_TIME),
                  ),
                )}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
  };

  return (
    <>
      {ws ? (
        <ProjectPulse
          ws={ws}
          base={base}
          updates={updates}
          readAt={readAt ? new Date(readAt) : null}
          client={client}
        />
      ) : null}
      {slots.length ? (
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-ink">
            Today in {ctx.subAccount.name}
          </h2>
          <CustomizeDashboard subAccountId={subAccountId} slots={slots} />
        </div>
      ) : null}
      {shown.size === 0 && ws ? null : shown.size === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title={
            slots.length ? "Every widget is hidden" : "Nothing to show yet"
          }
        >
          {slots.length
            ? "Use Customize to show some again."
            : "The widgets follow the modules you can open."}
        </EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {slots.filter((s) => s.shown).map((s) => widgets[s.key]())}
        </div>
      )}
      {pinned.length ? (
        <section aria-labelledby="pinned-reports" className="mt-6">
          <h2 id="pinned-reports" className="mb-4 text-base font-semibold text-ink">
            My reports
          </h2>
          <div className="grid gap-6 lg:grid-cols-2">
            {pinned.map(({ report, result }) => (
              <Card key={report.id} data-dashboard-report={report.name}>
                <CardHeader
                  title={
                    <Link href={`${base}/reporting/custom/${report.id}`} className="hover:underline">
                      {report.name}
                    </Link>
                  }
                  description={describeReport(report.definition)}
                />
                <CardBody>
                  {result ? <ReportView result={result} title={describeReport(report.definition)} /> : <p className="text-sm text-muted">This report couldn&apos;t be counted.</p>}
                </CardBody>
              </Card>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
