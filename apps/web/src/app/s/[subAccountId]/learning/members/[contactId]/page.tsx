import { memberLearning, type MemberLesson } from "@asr/core";
import { ArrowLeft, Award, Check } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader } from "@/components/ui";
import { StatTile } from "@/components/charts";
import { asUser } from "@/lib/session";
import { requireLearning } from "../../access";
import { watchTime } from "@/lib/watch-time";
import { lessonProgressAction, resetCourseAction } from "./actions";

export const metadata = { title: "Member · Courses & Community" };

/**
 * Member detail (docs/COURSES.md "Member detail"): one person's courses module by module and lesson by lesson, watch
 * time, quiz results, assignments and certificates, their posts and comments, and the team's actions on their progress.
 */
export default async function MemberDetailPage({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId, contactId } = await params;
  const ctx = await requireLearning(subAccountId);
  const m = await asUser((tx) => memberLearning(tx, subAccountId, contactId));
  if (!m) notFound();
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const day = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: tz });
  const when = (d: Date | null) => (d ? day.format(d) : "—");
  const canEdit = ctx.courses && (ctx.manager || ctx.permissions.includes("courses.edit"));
  const watched = m.courses.reduce((n, c) => n + c.secondsWatched, 0);

  return (
    <div className="space-y-6" data-testid="member-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href={`/s/${subAccountId}/learning/members`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
            <ArrowLeft className="size-4" aria-hidden /> Members & access
          </Link>
          <h2 className="mt-1 text-lg font-semibold text-ink">
            {m.name} {m.team ? <Badge tone="brand">Team</Badge> : null}
          </h2>
          {m.email ? <p className="text-sm text-muted">{m.email}</p> : null}
        </div>
        <Link href={`/s/${subAccountId}/contacts/${contactId}`} className="text-sm font-medium text-brand hover:underline">Open contact</Link>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {ctx.courses ? <StatTile label="Courses" value={String(m.courses.length)} /> : null}
        {ctx.courses ? <StatTile label="Lessons completed" value={String(m.courses.reduce((n, c) => n + c.lessonsDone, 0))} /> : null}
        {ctx.courses ? <StatTile label="Watch time" value={watchTime(watched)} /> : null}
        <StatTile label="Active days" value={String(m.activeDays)} hint={m.lastVisitAt ? `Last visit ${when(m.lastVisitAt)}` : "No portal visit yet"} />
        {ctx.community ? <StatTile label="Level" value={String(m.level)} hint={m.toNextLevel == null ? `${m.points} points (top level)` : `${m.points} points, ${m.toNextLevel} to the next level`} /> : null}
      </div>

      {ctx.courses ? (
        m.courses.length ? (
          m.courses.map((c) => (
            <Card key={c.courseId} data-member-course={c.title}>
              <CardHeader
                title={c.title}
                description={`Got access ${when(c.enrolledAt)}${c.source === "team" ? " (team access)" : ""} · ${c.lessonsDone} of ${c.lessons} lessons${c.completedAt ? ` · completed ${when(c.completedAt)}` : ""} · ${watchTime(c.secondsWatched)} watched`}
                actions={
                  <div className="flex items-center gap-2">
                    {c.certificate ? (
                      <Badge tone="success">
                        <Award className="mr-1 inline size-3.5" aria-hidden />Certificate {c.certificate.code}
                      </Badge>
                    ) : null}
                    {canEdit && c.lessonsDone ? (
                      <ActionForm action={resetCourseAction.bind(null, subAccountId, contactId, c.courseId)}>
                        <SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Reset ${m.name}'s progress in ${c.title}? Every completed lesson, their watch time and video positions are cleared. Quiz results and certificates are kept.`}>
                          Reset course
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </div>
                }
              />
              <CardBody className="space-y-4">
                {c.modules.map((mod) => (
                  <div key={mod.id}>
                    <p className="text-xs font-medium tracking-wide text-muted uppercase">
                      {mod.title} · {mod.done}/{mod.lessons.length}
                    </p>
                    <ul className="mt-1 divide-y divide-line rounded-lg border border-line">
                      {mod.lessons.map((l) => (
                        <LessonRow key={l.id} lesson={l} when={when} canEdit={canEdit} subAccountId={subAccountId} contactId={contactId} />
                      ))}
                    </ul>
                  </div>
                ))}
                {c.modules.length === 0 ? <p className="text-sm text-muted">This course has no lessons yet.</p> : null}
              </CardBody>
            </Card>
          ))
        ) : (
          <Card>
            <CardBody><p className="text-sm text-muted">No courses yet.</p></CardBody>
          </Card>
        )
      ) : null}

      {ctx.community ? (
        <Card>
          <CardHeader
            title="Community"
            description={`${m.community.postCount} ${m.community.postCount === 1 ? "post" : "posts"} · ${m.community.commentCount} ${m.community.commentCount === 1 ? "comment" : "comments"} · ${m.community.likesReceived} ${m.community.likesReceived === 1 ? "like" : "likes"} received`}
          />
          <CardBody className="space-y-4 text-sm">
            <p className="text-muted">
              Groups: {m.community.groups.length ? m.community.groups.map((g) => `${g.name} (since ${when(g.joinedAt)})`).join(", ") : "none"}
            </p>
            {m.community.posts.length || m.community.comments.length ? (
              <ul className="space-y-2" data-testid="member-activity">
                {[...m.community.posts.map((p) => ({ ...p, kind: "post" as const, href: `/s/${subAccountId}/learning/community/${p.communityId}/p/${p.id}` })),
                  ...m.community.comments.map((k) => ({ ...k, title: null, kind: "comment" as const, href: `/s/${subAccountId}/learning/community/${k.communityId}/p/${k.postId}` }))]
                  .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
                  .slice(0, 50)
                  .map((x) => (
                    <li key={`${x.kind}-${x.id}`} className="flex gap-3">
                      <span className="w-24 shrink-0 text-xs text-muted">{when(x.createdAt)}</span>
                      <span className="min-w-0">
                        <span className="text-xs text-muted">{x.kind === "post" ? "Posted" : "Commented"} in {x.space}: </span>
                        <Link href={x.href} className="text-ink hover:underline">{x.title ? `${x.title}: ` : ""}{x.excerpt}</Link>
                      </span>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="text-muted">No posts or comments yet.</p>
            )}
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

function LessonRow({ lesson: l, when, canEdit, subAccountId, contactId }: { lesson: MemberLesson; when: (d: Date | null) => string; canEdit: boolean; subAccountId: string; contactId: string }) {
  const touched = !!(l.completedAt || l.percentWatched != null);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm" data-lesson={l.title}>
      <span className="flex min-w-48 flex-1 items-center gap-2">
        {l.completedAt ? <Check className="size-4 text-success" aria-label="Completed" /> : <span className="size-4 rounded-full border border-line" aria-label="Not completed" />}
        <span className="text-ink">{l.title}</span>
      </span>
      <span className="w-28 text-xs text-muted" data-col="done">{l.completedAt ? `Done ${when(l.completedAt)}` : "Not done"}</span>
      <span className="w-32 text-xs text-muted tabular-nums" data-col="watched">
        {l.hasVideo ? (l.percentWatched == null ? "Not watched" : `${l.percentWatched}% · ${watchTime(l.secondsWatched)}`) : "No video"}
      </span>
      {l.quiz ? <span className="text-xs text-muted">Quiz {l.quiz.bestScore}%{l.quiz.passed ? " passed" : ""} ({l.quiz.attempts} {l.quiz.attempts === 1 ? "try" : "tries"})</span> : null}
      {l.assignment ? <span className="text-xs text-muted">Assignment: {l.assignment.replace(/_/g, " ")}</span> : null}
      {canEdit ? (
        <span className="ml-auto flex gap-1">
          {!l.completedAt ? (
            <ActionForm action={lessonProgressAction.bind(null, subAccountId, contactId, l.id, "complete")}>
              <SubmitButton variant="ghost" size="sm" aria-label={`Mark ${l.title} complete`}>Mark complete</SubmitButton>
            </ActionForm>
          ) : null}
          {touched ? (
            <ActionForm action={lessonProgressAction.bind(null, subAccountId, contactId, l.id, "reset")}>
              <SubmitButton variant="ghost" size="sm" aria-label={`Reset ${l.title}`} confirm={`Reset ${l.title}? Its completion, watch time and video position are cleared.`}>Reset</SubmitButton>
            </ActionForm>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}
