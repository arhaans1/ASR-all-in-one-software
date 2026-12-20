import { COMPLETION_BANDS, courseAnalytics, courseWatchReport, engagementAnalytics, learningOverviewStats, lessonRetention, POINTS_RULES, upgradeFunnelAnalytics } from "@asr/core";
import { Download } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, Heatmap, RankedBars, StatTile } from "@/components/charts";
import { buttonClass, Card, CardBody, CardHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

export const metadata = { title: "Analytics · Courses & Community" };

const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const num = (v: number) => v.toLocaleString("en-IN");
const weekLabel = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Courses & Community → Analytics (docs/COURSES.md "Analytics"): Overview (members, activity, the busiest times) and
 * Courses (each course's numbers; one course's completion bands, lesson watch funnel and retention curve). Read as the
 * team member (RLS); the team's own portal identities are never counted.
 */
export default async function LearningAnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ view?: string; course?: string; lesson?: string; days?: string }>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(subAccountId);
  const view = sp.view === "courses" && ctx.courses ? "courses" : sp.view === "engagement" && ctx.community ? "engagement" : "overview";
  const base = `/s/${subAccountId}/learning/analytics`;
  const tz = ctx.subAccount.timezone ?? "Asia/Kolkata";
  const views = [{ key: "overview", label: "Overview" }, ...(ctx.courses ? [{ key: "courses", label: "Courses" }] : []), ...(ctx.community ? [{ key: "engagement", label: "Engagement" }] : [])];

  return (
    <div className="space-y-6" data-testid="learning-analytics">
      <nav aria-label="Analytics views" className="flex gap-1">
        {views.map((v) => (
          <Link
            key={v.key}
            href={v.key === "overview" ? base : `${base}?view=${v.key}`}
            aria-current={view === v.key ? "page" : undefined}
            className={cn("rounded-lg px-3 py-1.5 text-sm", view === v.key ? "bg-brand/10 font-medium text-brand" : "text-muted hover:bg-surface-muted hover:text-ink")}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      {view === "overview" ? <Overview subAccountId={subAccountId} tz={tz} courses={ctx.courses} community={ctx.community} /> : null}
      {view === "courses" ? <Courses subAccountId={subAccountId} base={base} courseId={sp.course} lessonId={sp.lesson} /> : null}
      {view === "engagement" ? <Engagement subAccountId={subAccountId} portalId={ctx.portal.id} base={base} tz={tz} days={sp.days === "7" ? 7 : sp.days === "90" ? 90 : 30} /> : null}
    </div>
  );
}

async function Overview({ subAccountId, tz, courses, community }: { subAccountId: string; tz: string; courses: boolean; community: boolean }) {
  const o = await asUser((tx) => learningOverviewStats(tx, subAccountId, tz));
  const weeks = (pick: (w: (typeof o.weeks)[number]) => number) => o.weeks.map((w) => ({ day: w.week, value: pick(w) }));
  const xLabel = (key: string) => weekLabel.format(new Date(`${key}T00:00:00Z`));
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Members" value={num(o.members)} hint="With a course or in a community" />
        <StatTile label="New in the last 30 days" value={num(o.newMembers)} current={o.newMembers} previous={o.newMembersBefore} />
        <StatTile label="Active in the last 7 days" value={num(o.active7)} hint={`${num(o.active30)} in the last 30 days`} />
        {courses ? <StatTile label="Average course completion" value={pct(o.averageCompletion)} hint="Across everyone's courses" /> : null}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Members who visited" description="Each week, on your account's clock" />
          <CardBody>
            <DailyBars points={weeks((w) => w.visitors)} format={num} label="Members who visited each week" xLabel={xLabel} every={4} />
          </CardBody>
        </Card>
        {community ? (
          <Card>
            <CardHeader title="Posts and comments" description="By members each week" />
            <CardBody>
              <DailyBars points={weeks((w) => w.posts + w.comments)} format={num} label="Member posts and comments each week" xLabel={xLabel} every={4} />
              <p className="mt-2 text-xs text-muted">
                Last 12 weeks: {num(o.weeks.reduce((s, w) => s + w.posts, 0))} posts, {num(o.weeks.reduce((s, w) => s + w.comments, 0))} comments.
              </p>
            </CardBody>
          </Card>
        ) : null}
      </div>
      <Card>
        <CardHeader title="When members are active" description="Visits, posts, comments and completed lessons in the last 90 days" />
        <CardBody>
          <Heatmap cells={o.heatmap} label="Member activity by weekday and hour" unit="actions" zone={tz} />
        </CardBody>
      </Card>
    </>
  );
}

async function Courses({ subAccountId, base, courseId, lessonId }: { subAccountId: string; base: string; courseId?: string; lessonId?: string }) {
  const list = await asUser((tx) => courseAnalytics(tx, subAccountId));
  const selected = list.find((c) => c.id === courseId) ?? list.find((c) => c.enrolled > 0) ?? list[0] ?? null;
  if (!selected) return <p className="text-sm text-muted">No courses yet. Numbers show here once you have a course with students.</p>;
  const [report, retention] = await asUser(async (tx) => {
    const r = await courseWatchReport(tx, subAccountId, selected.id);
    const lesson = r.lessons.find((l) => l.id === lessonId) ?? r.lessons.find((l) => l.viewers > 0) ?? null;
    return [r, lesson ? { lesson, curve: await lessonRetention(tx, subAccountId, lesson.id) } : null] as const;
  });
  const days = (v: number | null) => (v == null ? "—" : v < 1 ? "Under a day" : `${Math.round(v)} days`);
  return (
    <>
      <div className={table.wrap}>
        <table className={table.table} data-testid="course-analytics">
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Course</th>
              <th className={`${table.th} text-right`}>Students</th>
              <th className={`${table.th} text-right`}>Started</th>
              <th className={`${table.th} text-right`}>Completed</th>
              <th className={`${table.th} text-right`}>Completion rate</th>
              <th className={`${table.th} text-right`}>Average progress</th>
              <th className={`${table.th} text-right`}>Time to complete</th>
              <th className={`${table.th} text-right`}>Last 30 days</th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id} className={cn(table.row, c.id === selected.id && "bg-brand/5")}>
                <td className={table.td}>
                  <Link href={`${base}?view=courses&course=${c.id}`} className="font-medium text-ink hover:underline">{c.title}</Link>
                  {c.status !== "published" ? <span className="ml-2 text-xs text-muted">Draft</span> : null}
                </td>
                <td className={`${table.td} text-right tabular-nums`}>{num(c.enrolled)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{num(c.started)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{num(c.completed)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{c.enrolled ? pct(c.completed / c.enrolled) : "—"}</td>
                <td className={`${table.td} text-right tabular-nums`}>{pct(c.averageProgress)}</td>
                <td className={`${table.td} text-right tabular-nums`}>{days(c.averageDaysToComplete)}</td>
                <td className={`${table.td} text-right text-xs text-muted tabular-nums`}>
                  +{num(c.enrolled30)} students{change(c.enrolled30, c.enrolledBefore30)}
                  <br />
                  {num(c.completed30)} completed{change(c.completed30, c.completedBefore30)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{selected.title}</h2>
        <a
          href={`${base}/export?course=${selected.id}`}
          className={buttonClass("secondary", "md", "gap-1.5 px-3")}
          data-testid="lesson-progress-export"
        >
          <Download className="size-4" aria-hidden /> Export lesson progress
        </a>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="How far students got" description="Students with access now, by share of lessons completed" />
          <CardBody>
            <RankedBars rows={COMPLETION_BANDS.map((label, i) => ({ label, value: report.bands[i] ?? 0 }))} format={(v) => `${num(v)} ${v === 1 ? "student" : "students"}`} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader
            title={retention ? `Where viewers stop: ${retention.lesson.title}` : "Where viewers stop"}
            description="Share of viewers who watched each part of the video (pick a lesson below)"
          />
          <CardBody>
            {retention?.curve ? (
              <>
                <DailyBars
                  points={retention.curve.curve.map((v, i) => ({ day: String(i + 1), value: Math.round(v * 100) }))}
                  format={(v) => `${v}%`}
                  label={`Viewers still watching through ${retention.lesson.title}`}
                  xLabel={(k) => `${k}%`}
                  every={25}
                />
                <p className="mt-2 text-xs text-muted">{num(retention.curve.viewers)} {retention.curve.viewers === 1 ? "viewer" : "viewers"}. Skipped parts don&apos;t count as watched.</p>
              </>
            ) : (
              <p className="text-sm text-muted">Nobody has watched a video in this course yet.</p>
            )}
          </CardBody>
        </Card>
      </div>

      <div className={table.wrap}>
        <table className={table.table} data-testid="lesson-analytics">
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Lesson</th>
              <th className={`${table.th} text-right`}>Completed</th>
              <th className={`${table.th} text-right`}>Viewers</th>
              <th className={`${table.th} text-right`}>Average watched</th>
              <th className={`${table.th} text-right`}>Watched 25% · 50% · 75% · 95%+</th>
              <th className={`${table.th} text-right`}>Minutes per viewer</th>
            </tr>
          </thead>
          <tbody>
            {report.lessons.map((l) => (
              <tr key={l.id} className={cn(table.row, retention?.lesson.id === l.id && "bg-brand/5")}>
                <td className={table.td}>
                  {l.viewers > 0 ? (
                    <Link href={`${base}?view=courses&course=${selected.id}&lesson=${l.id}`} className="font-medium text-ink hover:underline">{l.title}</Link>
                  ) : (
                    <span className="font-medium text-ink">{l.title}</span>
                  )}
                  <span className="block text-xs text-muted">{l.moduleTitle}</span>
                </td>
                <td className={`${table.td} text-right tabular-nums`}>{num(l.done)}{selected.enrolled ? <span className="text-xs text-muted"> ({pct(l.done / selected.enrolled)})</span> : null}</td>
                <td className={`${table.td} text-right tabular-nums`}>{l.hasVideo ? num(l.viewers) : "—"}</td>
                <td className={`${table.td} text-right tabular-nums`}>{l.averageWatched == null ? "—" : `${Math.round(l.averageWatched)}%`}</td>
                <td className={`${table.td} text-right tabular-nums`}>{l.viewers ? l.funnel.map(num).join(" · ") : "—"}</td>
                <td className={`${table.td} text-right tabular-nums`}>{l.averageMinutes == null ? "—" : l.averageMinutes.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** " (▲ 50%)" against the 30 days before; nothing when there's nothing to compare with. */
function change(now: number, before: number) {
  if (!before) return "";
  const d = Math.round(((now - before) / before) * 100);
  return ` (${d >= 0 ? "▲" : "▼"} ${Math.abs(d)}%)`;
}

const RULE_LABELS: Record<string, string> = Object.fromEntries(POINTS_RULES.map((r) => [r.key, r.label]));

/** Engagement (docs/COMMUNITY.md "Engagement analytics"): points, check-ins, events, challenges and the upgrade funnel. */
async function Engagement({ subAccountId, portalId, base, tz, days }: { subAccountId: string; portalId: string; base: string; tz: string; days: number }) {
  const [e, f] = await asUser(async (tx) => [await engagementAnalytics(tx, subAccountId, { portalId, days, timeZone: tz }), await upgradeFunnelAnalytics(tx, subAccountId, { portalId, days })] as const);
  const dayLabel = (key: string) => weekLabel.format(new Date(`${key}T00:00:00Z`));
  return (
    <div className="space-y-6" data-testid="engagement-analytics">
      <nav aria-label="Period" className="flex gap-1">
        {[7, 30, 90].map((d) => (
          <Link
            key={d}
            href={`${base}?view=engagement&days=${d}`}
            aria-current={days === d ? "page" : undefined}
            className={cn("rounded-lg px-3 py-1.5 text-sm", days === d ? "bg-brand/10 font-medium text-brand" : "text-muted hover:bg-surface-muted hover:text-ink")}
          >
            Last {d} days
          </Link>
        ))}
      </nav>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Members who earned points" value={num(e.activeMembers)} />
        <StatTile label="Points given" value={num(e.points)} hint="After take-backs" />
        <StatTile label="Check-ins" value={num(e.checkins)} hint={`${num(e.onStreak)} on a 7-day streak now`} />
        <StatTile label="Badges earned" value={num(e.badgesAwarded)} />
        <StatTile label="Event RSVPs" value={num(e.rsvps)} />
        <StatTile label="Joined a live room" value={num(e.attended)} />
        <StatTile label="Joined a challenge" value={num(e.challengeJoins)} />
        <StatTile label="Completed a challenge" value={num(e.challengeCompletions)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Active members" description="Members who earned points each day, on your account's clock" />
          <CardBody>
            <DailyBars points={e.daily.map((d) => ({ day: d.day, value: d.active }))} format={num} label="Active members each day" xLabel={dayLabel} every={Math.max(1, Math.round(days / 6))} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Where points come from" />
          <CardBody>
            <RankedBars rows={e.byRule.map((r) => ({ label: RULE_LABELS[r.rule] ?? (r.rule === "manual" ? "Given by the team" : r.rule), value: r.points, note: `${num(r.members)} members` }))} format={(v) => `${num(v)} points`} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Most points" description="Top members in the period" />
          <CardBody>
            <RankedBars rows={e.topMembers.map((m) => ({ label: m.name, value: m.points }))} format={(v) => `${num(v)} points`} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Upgrade funnel" description="Members at each step, and the share who went on from the step before" />
          <CardBody>
            <ol className="space-y-2.5" data-testid="upgrade-funnel">
              {f.steps.map((s) => (
                <li key={s.step} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-ink">{s.label}</span>
                  <span className="tabular-nums text-muted">
                    <span className="font-semibold text-ink">{num(s.members)}</span>
                    {s.rate == null ? "" : ` · ${pct(s.rate)}`}
                  </span>
                </li>
              ))}
            </ol>
            {f.byTier.length ? (
              <div className="mt-4 overflow-x-auto">
                <table className={table.table}>
                  <thead className={table.head}>
                    <tr>
                      <th className={table.th}>Tier</th>
                      <th className={table.th}>Upgrade page</th>
                      <th className={table.th}>Checkout</th>
                      <th className={table.th}>Bought</th>
                    </tr>
                  </thead>
                  <tbody>
                    {f.byTier.map((t) => (
                      <tr key={t.tierId ?? "any"} className={table.row}>
                        <td className={table.td}>{t.tier}</td>
                        <td className={table.td}>{num(t.upgradeViews)}</td>
                        <td className={table.td}>{num(t.checkouts)}</td>
                        <td className={table.td}>{num(t.purchases)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
