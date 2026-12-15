import { learningOverview, portalShareLinks, portalUrl } from "@asr/core";
import { CheckCircle2, Circle, Globe } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { CopyLink } from "@/components/copy-link";
import { Card, CardHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { plural } from "@/lib/plural";
import { asPortalUser } from "@/lib/learning-portal";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { requireLearning } from "./access";
import { ShareLinks, type ShareRow } from "./share-links";

export const metadata = { title: "Courses & Community" };

/** The area's Overview tab (docs/COURSES.md "Courses & Community area"). */
export default async function LearningOverviewPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const origin = await requestOrigin();
  const ctx = await requireLearning(subAccountId);
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM"): its numbers, link and share links.
  const [o, portal, links] = await asPortalUser(ctx.portal.id, async (tx) => [await learningOverview(tx, subAccountId), await portalUrl(tx, ctx.portal.id, origin), await portalShareLinks(tx, subAccountId)] as const);
  const shareRows: ShareRow[] = links.map((l) => ({
    kind: l.kind,
    id: l.id,
    name: l.name,
    url: `${portal}${l.path}`,
    note: l.startsAt ? `${zoneTime(l.startsAt, ctx.subAccount.timezone, SHORT_TIME)} · ${l.note}` : l.note,
  }));
  const base = `/s/${subAccountId}/learning`;
  const percent = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
  const attention = [
    ...(ctx.community
      ? [
          { n: o.attention.waitingPosts, label: plural(o.attention.waitingPosts, "post") + " waiting for approval", href: `${base}/community` },
          { n: o.attention.joinRequests, label: plural(o.attention.joinRequests, "request") + " to join a group", href: `${base}/community` },
        ]
      : []),
    ...(ctx.courses
      ? [
          { n: o.attention.assignmentsToReview, label: plural(o.attention.assignmentsToReview, "assignment") + " to review", href: `${base}/courses` },
          { n: o.attention.unansweredQuestions, label: plural(o.attention.unansweredQuestions, "lesson question") + " without a reply", href: `${base}/courses` },
        ]
      : []),
  ].filter((a) => a.n > 0);
  const checklist = [
    ...(ctx.courses ? [{ done: o.checklist.coursePublished, label: "Publish your first course", href: `${base}/courses` }] : []),
    ...(ctx.community
      ? [
          { done: o.checklist.communityLive, label: "Make your community live", href: `${base}/community` },
          { done: o.checklist.welcomePost, label: "Write a welcome post in the main community", href: `${base}/community` },
        ]
      : []),
    { done: o.checklist.firstMember, label: "Add your first member", href: `${base}/members` },
  ];
  return (
    <div className="space-y-6" data-testid="learning-overview">
      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-xs sm:flex-row sm:items-center">
        <div className="flex items-center gap-3 sm:w-56 sm:shrink-0">
          <span className="grid size-9 place-items-center rounded-lg bg-brand/10 text-brand"><Globe className="size-4" aria-hidden /></span>
          <div>
            <p className="text-sm font-medium text-ink">{ctx.portals.length > 1 ? ctx.portal.name : "Member portal"}</p>
            <p className="text-xs text-muted">Where members sign in</p>
          </div>
        </div>
        <div className="min-w-0 flex-1"><CopyLink url={portal} label="Member portal link" qrName="member-portal" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Members" value={o.members.toLocaleString("en-IN")} hint={o.teamMembers ? `incl. ${o.teamMembers.toLocaleString("en-IN")} team` : undefined} href={`${base}/members`} />
        <Stat label="Active this week" value={o.activeThisWeek.toLocaleString("en-IN")} href={`${base}/members`} />
        {ctx.courses ? <Stat label="Courses" value={o.courses.toLocaleString("en-IN")} hint={`${o.publishedCourses} published`} href={`${base}/courses`} /> : null}
        {ctx.courses ? <Stat label="Average completion" value={percent(o.averageCompletion)} /> : null}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Needs attention" />
          {attention.length ? (
            <ul className="divide-y divide-line" data-testid="needs-attention">
              {attention.map((a) => (
                <li key={a.label}>
                  <Link href={a.href} className="flex items-center justify-between gap-3 px-5 py-3 text-sm text-ink hover:bg-surface-muted">
                    <span>{a.label}</span>
                    <span aria-hidden className="text-muted">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 pb-5 text-sm text-muted">Nothing waiting. Posts to approve, join requests, assignments and lesson questions show up here.</p>
          )}
        </Card>
        <Card>
          <CardHeader title="Getting set up" description={`${checklist.filter((c) => c.done).length} of ${checklist.length} done`} />
          <ul className="divide-y divide-line" data-testid="build-checklist">
            {checklist.map((c) => (
              <li key={c.label}>
                <Link href={c.href} className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-surface-muted">
                  {c.done ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="size-4 shrink-0 text-muted" aria-label="To do" />}
                  <span className={cn(c.done ? "text-muted line-through" : "text-ink")}>{c.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card>
        <CardHeader title="Share links" description="Send these, or print their QR codes. People who aren't signed in sign in first, then land on the page." />
        {shareRows.length ? (
          <ShareLinks rows={shareRows} />
        ) : (
          <p className="px-5 pb-5 text-sm text-muted">Published courses, live groups and upcoming events get their own links here.</p>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value, hint, href }: { label: string; value: string; hint?: string; href?: string }) {
  const body: ReactNode = (
    <>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-ink tabular-nums">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
    </>
  );
  const cls = "block rounded-xl border border-line bg-surface p-4 shadow-xs";
  return href ? <Link href={href} className={cn(cls, "transition hover:border-brand/40")}>{body}</Link> : <div className={cls}>{body}</div>;
}
