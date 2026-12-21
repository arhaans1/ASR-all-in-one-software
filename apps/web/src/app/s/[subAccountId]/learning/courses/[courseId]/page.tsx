import { attachmentFileIds, lessonFileInfo, ASSIGNMENT_STATUS_LABELS, fileSizeLabel, canManage, courseProducts, groupCourseRuleText, formatMoney, listCommunities, listCourseGroups, listImportableLessons, canRemoveMembers, listBlockedMembers, countCourseComments, courseAssignmentSubmissions, courseProgress, courseQuizResults, formatCertificateCode, getCourse, getLevels, LEVEL_POINTS, listCourseComments, listCourses, listStudents, storedAssignment, storedQuiz, oneByOne, portalUrl, setPortalScope } from "@asr/core";
import { ArrowLeft, CheckCircle2, ChevronRight, Circle, Paperclip } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { StatTile } from "@/components/charts";
import { CopyLink } from "@/components/copy-link";
import { DuplicateButton } from "@/components/duplicate-button";
import { MediaUrlInput } from "@/components/library-picker";
import { Badge, Card, CardBody, CardHeader, Field, Input, Label, LinkTabs, PageHeader, Select, Textarea, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createCourseGroupAction } from "../../community/actions";
import { deleteCommentAction, deleteCourseAction, duplicateCourseAction, enrollAction, makePrivateAction, replyCommentAction, reviewAssignmentAction, setBundleAction, setUnlockLevelAction, previewStudentAction, setEnrollmentAction, studentLinkAction, updateCourseAction, moveCourseAction } from "../actions";
import { ContentEditor } from "./content-editor";
import { plural } from "@/lib/plural";
import { zoneTime } from "@/lib/zone-time";
import { BlockedMembersCard } from "@/components/blocked-members-card";
import { RemoveMemberButton } from "@/components/remove-member-button";
import { AddGroupCourse, GROUP_COURSES_HELP, GroupCourseRow } from "../../group-courses";

export const metadata = { title: "Course" };
const DATE: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

export default async function CoursePage({ params, searchParams }: { params: Promise<{ subAccountId: string; courseId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { subAccountId, courseId } = await params;
  const tab = (await searchParams).tab ?? "content";
  const validId = /^[0-9a-f-]{36}$/i.test(courseId);
  // Loads while the access check runs (RLS applies); after the course, the tab's queries run one by one.
  const loaded = startLoading(
    validId
      ? asUser(async (tx) => {
          const course = await getCourse(tx, subAccountId, courseId);
          if (!course) return null;
          // Bundles and included groups stay within the course's own community (docs/MULTI-PORTAL.md).
          await setPortalScope(tx, course.portalId);
          const [students, progress, quizResults, assignments, comments, commentCount, others, canRemove, blocked, groups, givenBy, importable, sellers, levels, libraryFiles] = await oneByOne(
            () => tab === "students" ? listStudents(tx, courseId) : [],
            () => tab === "progress" ? courseProgress(tx, courseId) : null,
            () => tab === "quizzes" ? courseQuizResults(tx, courseId) : [],
            () => tab === "assignments" ? courseAssignmentSubmissions(tx, courseId) : [],
            () => tab === "comments" ? listCourseComments(tx, courseId) : [],
            () => countCourseComments(tx, courseId),
            () => tab === "settings" || course.bundleCourseIds.length || course.inBundles.length ? listCourses(tx, subAccountId).then((all) => all.filter((c) => c.id !== courseId)) : [],
            () => tab === "students" ? canRemoveMembers(tx, subAccountId) : false,
            () => tab === "students" ? listBlockedMembers(tx, subAccountId) : [],
            () => tab === "settings" ? listCommunities(tx, subAccountId).then((all) => all.filter((g) => g.kind === "group" && g.courseId !== courseId)).catch(() => []) : [],
            () => tab === "settings" ? listCourseGroups(tx, courseId).catch(() => []) : [],
            () => tab === "content" ? listImportableLessons(tx, subAccountId, courseId) : [],
            () => tab === "settings" ? courseProducts(tx, subAccountId, courseId).catch(() => []) : [],
            // The course's community levels, with their names, for "At a community level".
            () => tab === "settings" ? getLevels(tx, subAccountId, course.portalId).catch(() => null) : null,
            // Lessons' Library downloads as they are now: current names, and any deleted from the Library (docs/COURSES.md "Library files as downloads").
            () => tab === "content" ? lessonFileInfo(tx, subAccountId, course.modules.flatMap((m) => m.lessons.flatMap((l) => attachmentFileIds(l.attachments)))) : {},
          );
          return { course, students, progress, quizResults, assignments, comments, commentCount, others, canRemove, blocked, groups, givenBy, importable, sellers, levels, libraryFiles };
        })
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "courses");
  if (!validId) notFound();
  const { portals } = tab === "settings" ? await learningPortals(subAccountId) : { portals: [] };
  const data = await loaded();
  if (!data) notFound();
  const { course, students, progress, quizResults, assignments, comments, commentCount, others, canRemove, blocked, groups, givenBy, importable, sellers, levels, libraryFiles } = data;
  const included = course.bundleCourseIds.map((id) => others.find((c) => c.id === id)).filter((c) => c !== undefined);
  const hasQuizzes = course.modules.some((m) => m.lessons.some((l) => storedQuiz(l.quiz)));
  const hasAssignments = course.modules.some((m) => m.lessons.some((l) => storedAssignment(l.assignment)));
  const manager = canManage(ctx.level);
  const totalLessons = course.modules.reduce((n, m) => n + m.lessons.length, 0);
  const base = `/s/${subAccountId}/learning/courses/${courseId}`;
  const tabs = [["content", "Content"], ["students", "Students"], ["progress", "Progress"], ...(hasQuizzes || tab === "quizzes" ? [["quizzes", "Quiz results"]] : []), ...(hasAssignments || tab === "assignments" ? [["assignments", "Assignments"]] : []), ...(course.commentsEnabled || commentCount > 0 || tab === "comments" ? [["comments", `Comments${commentCount ? ` (${commentCount})` : ""}`]] : []), ...(manager ? [["settings", "Settings"]] : [])] as const;

  return (
    <>
      <Link href={`/s/${subAccountId}/learning/courses`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Courses</Link>
      <PageHeader title={course.title} description={course.bundleCourseIds.length ? `Bundle · ${plural(course.bundleCourseIds.length, "course")}${totalLessons ? ` · plus ${plural(totalLessons, "lesson")} of its own` : ""}` : `${plural(course.modules.length, "module")} · ${plural(totalLessons, "lesson")}`} actions={<div className="flex items-center gap-2">{course.status === "published" ? <Badge tone="success">Published</Badge> : <Badge>Draft — students can't see it yet</Badge>}<DuplicateButton action={duplicateCourseAction.bind(null, subAccountId, course.id)} /></div>} />
      <LinkTabs label="Course sections" tabs={tabs.map(([key, label]) => ({ href: `${base}?tab=${key}`, label, on: tab === key, key }))} />

      {tab === "content" && included.length ? (
        <Card className="mb-6">
          <CardHeader title="Included courses" description="Everyone with access to this bundle gets these courses. Change the list in Settings." />
          <CardBody>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {included.map((c) => (
                <li key={c.id}>
                  <Link href={`/s/${subAccountId}/learning/courses/${c.id}`} className="font-medium text-brand hover:underline">{c.title}</Link>
                  <span className="text-muted"> · {plural(c.lessons, "lesson")}{c.status === "published" ? "" : " · Draft, hidden from students"}</span>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      ) : null}
      {tab === "content" ? (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,48rem)_18rem]">
          <ContentEditor
            subAccountId={subAccountId}
            courseId={courseId}
            canEdit={manager}
            importable={manager ? importable : []}
            libraryFiles={libraryFiles}
            modules={course.modules.map((m) => ({ id: m.id, title: m.title, dripDays: m.dripDays, dripOn: m.dripOn, thumbnailUrl: m.thumbnailUrl ?? "", lessons: m.lessons.map((l) => ({ id: l.id, title: l.title, videoUrl: l.videoUrl ?? "", thumbnailUrl: l.thumbnailUrl ?? "", body: l.body ?? "", attachments: l.attachments, quiz: storedQuiz(l.quiz), assignment: storedAssignment(l.assignment), freePreview: l.freePreview })) }))}
          />
          <aside className="space-y-4 xl:sticky xl:top-6">
            <Card>
              <CardHeader title="Launch checklist" />
              <ul className="space-y-1 px-3 pb-3 text-sm">
                {[
                  [totalLessons > 0 || included.length > 0, course.bundleCourseIds.length ? "Courses included" : "Lessons added", null],
                  [Boolean(course.description), "Description written", `${base}?tab=settings`],
                  [Boolean(course.coverImageUrl), "Cover image added", `${base}?tab=settings`],
                  [course.status === "published", "Published", `${base}?tab=settings`],
                  [Boolean(course.group), "Community group", `${base}?tab=settings`],
                ].map(([done, label, href]) => (
                  <li key={label as string}>
                    {href && !done && manager ? (
                      <Link href={href as string} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-muted hover:bg-surface-muted hover:text-ink">
                        <Circle className="size-4 text-line" aria-hidden />{label as string}
                        <ChevronRight className="ml-auto size-3.5" aria-hidden />
                      </Link>
                    ) : (
                      <div className={cn("flex items-center gap-2 px-2 py-1.5", done ? "text-ink" : "text-muted")}>
                        {done ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <Circle className="size-4 text-line" aria-hidden />}{label as string}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardBody className="space-y-2 text-sm">
                <p className="font-medium text-ink">Give students access</p>
                <p className="text-xs text-muted">Add students by hand, sell it with a product, or grant it in an automation.</p>
                <Link href={`${base}?tab=students`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">Manage access <ChevronRight className="size-3.5" aria-hidden /></Link>
              </CardBody>
            </Card>
          </aside>
        </div>
      ) : null}

      {tab === "quizzes" ? (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Student</th>
                <th className={table.th}>Lesson</th>
                <th className={table.th}>Best score</th>
                <th className={table.th}>Tries</th>
                <th className={table.th}>Last try</th>
              </tr>
            </thead>
            <tbody>
              {quizResults.length === 0 ? <tr><td className={`${table.td} text-muted`} colSpan={5}>No quiz attempts yet.</td></tr> : null}
              {quizResults.map((r) => (
                <tr key={`${r.contactId}:${r.lessonId}`} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">{r.name}</Link>
                    {r.email ? <p className="text-xs text-muted">{r.email}</p> : null}
                  </td>
                  <td className={table.td}>{r.lessonTitle}</td>
                  <td className={table.td}>
                    {r.best}% <Badge tone={r.passed ? "success" : "warning"}>{r.passed ? "Passed" : "Not passed yet"}</Badge>
                  </td>
                  <td className={`${table.td} text-muted`}>{r.attempts}</td>
                  <td className={`${table.td} text-muted`}>{zoneTime(r.lastAt, ctx.subAccount.timezone, DATE)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {tab === "assignments" ? (
        <div className="max-w-3xl space-y-4">
          {assignments.length === 0 ? <Card><CardBody><p className="text-sm text-muted">No answers yet. Students hand in their answer under the lesson in the student portal.</p></CardBody></Card> : null}
          {assignments.map((a) => (
            <Card key={a.id}>
              <CardBody className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Link href={`/s/${subAccountId}/contacts/${a.contactId}`} className="font-medium text-ink hover:underline">{a.name}</Link>
                  <span className="text-muted">· {a.lessonTitle} · handed in {zoneTime(a.submittedAt, ctx.subAccount.timezone, DATE)}</span>
                  <Badge tone={a.status === "approved" ? "success" : a.status === "changes" ? "warning" : "neutral"}>{ASSIGNMENT_STATUS_LABELS[a.status]}</Badge>
                </div>
                {a.answer ? <p className="rounded-lg bg-surface-muted p-3 text-sm whitespace-pre-wrap text-ink">{a.answer}</p> : null}
                {a.files.length ? (
                  <ul className="flex flex-wrap gap-2" aria-label={`Files from ${a.name}`}>
                    {a.files.map((f) => (
                      <li key={f.path}>
                        <a href={`/s/${subAccountId}/learning/courses/${courseId}/assignment-file?submission=${a.id}&path=${encodeURIComponent(f.path)}`} className="inline-flex items-center gap-1.5 rounded-lg border border-control-border px-2.5 py-1.5 text-sm text-ink hover:bg-surface-muted">
                          <Paperclip className="size-3.5 text-muted" /> {f.name} <span className="text-xs text-muted">{fileSizeLabel(f.size)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {a.feedback && a.status !== "submitted" ? <p className="text-sm text-muted"><span className="font-medium text-ink">Your feedback:</span> {a.feedback}</p> : null}
                {a.feedback && a.status === "submitted" ? <p className="text-sm text-muted"><span className="font-medium text-ink">Last feedback:</span> {a.feedback}</p> : null}
                {manager && a.status !== "approved" ? (
                  <ActionForm action={reviewAssignmentAction.bind(null, subAccountId, courseId, a.id)} successMessage="Review saved." className="space-y-2">
                    <div className="grid gap-2 sm:grid-cols-[12rem_1fr]">
                      <div>
                        <Label htmlFor={`decision-${a.id}`}>Decision</Label>
                        <Select id={`decision-${a.id}`} name="status" defaultValue="approved">
                          <option value="approved">Approve</option>
                          <option value="changes">Ask for changes</option>
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor={`feedback-${a.id}`} hint="the student sees it">Feedback</Label>
                        <Textarea id={`feedback-${a.id}`} name="feedback" rows={2} maxLength={5000} />
                      </div>
                    </div>
                    <SubmitButton size="sm" aria-label={`Save review for ${a.name}`}>Save review</SubmitButton>
                  </ActionForm>
                ) : null}
              </CardBody>
            </Card>
          ))}
        </div>
      ) : null}
      {tab === "comments" ? (
        <div className="max-w-3xl space-y-4">
          {!course.commentsEnabled ? <p className="text-sm text-muted">Comments are turned off for this course (Settings), so students can't post new ones.</p> : null}
          {comments.length === 0 ? <Card><CardBody><p className="text-sm text-muted">No comments yet. Students can comment under each lesson in the student portal.</p></CardBody></Card> : null}
          {comments.map((c) => (
            <Card key={c.id}>
              <CardBody className="space-y-3">
                <CommentLine subAccountId={subAccountId} courseId={courseId} comment={c} canEdit={manager} lesson={c.lessonTitle} />
                {c.replies.length ? (
                  <div className="space-y-3 border-l-2 border-line pl-4">
                    {c.replies.map((r) => <CommentLine key={r.id} subAccountId={subAccountId} courseId={courseId} comment={r} canEdit={manager} />)}
                  </div>
                ) : null}
                {manager ? (
                  <ActionForm action={replyCommentAction.bind(null, subAccountId, courseId, c.id)} resetOnSuccess className="flex gap-2">
                    <Input name="body" aria-label={`Reply to ${c.author.name}`} placeholder="Reply as yourself…" required maxLength={2000} className="h-9" />
                    <SubmitButton size="sm" variant="secondary">Reply</SubmitButton>
                  </ActionForm>
                ) : null}
              </CardBody>
            </Card>
          ))}
        </div>
      ) : null}

      {tab === "progress" && progress ? (
        <div className="space-y-6" data-course-progress="">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Students" value={progress.students.toLocaleString("en-IN")} hint="With access now" />
            <StatTile label="Started" value={progress.started.toLocaleString("en-IN")} hint={progress.students ? `${Math.round((progress.started / progress.students) * 100)}% finished a lesson` : undefined} />
            <StatTile label="Finished" value={progress.finished.toLocaleString("en-IN")} hint={progress.students ? `${Math.round((progress.finished / progress.students) * 100)}% did every lesson` : undefined} />
            <StatTile label="Average progress" value={progress.average == null ? "—" : `${Math.round(progress.average * 100)}%`} />
          </div>
          <Card>
            <CardHeader title="By lesson" description="How many students with access finished each lesson, in course order: a big drop shows where students stop." />
            <CardBody className="p-0">
              {progress.lessons.length === 0 ? (
                <p className="p-6 text-sm text-muted">Add lessons in the Content tab first.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={`${table.table} ${table.stack}`}>
                    <thead className={table.head}>
                      <tr>
                        <th className={table.th}>Lesson</th>
                        <th className={table.th}>Module</th>
                        <th className={`${table.th} text-right`}>Finished</th>
                        <th className={`${table.th} w-1/3`}>Of students</th>
                      </tr>
                    </thead>
                    <tbody>
                      {progress.lessons.map((l, i) => {
                        const pct = progress.students ? Math.round((l.done / progress.students) * 100) : 0;
                        return (
                          <tr key={l.id} className={table.row} data-progress-lesson={l.title}>
                            <td className={`${table.td} max-w-xs truncate`} title={l.title} data-main=""><span className="mr-2 text-muted tabular-nums">{i + 1}.</span>{l.title}</td>
                            <td className={`${table.td} max-w-[12rem] truncate text-muted`} title={l.moduleTitle} data-label="Module">{l.moduleTitle}</td>
                            <td className={`${table.td} text-right tabular-nums`} data-actions="">{l.done.toLocaleString("en-IN")}</td>
                            <td className={table.td}>
                              <div className="flex items-center gap-2">
                                <div className="h-2 flex-1 overflow-hidden rounded-full bg-line" aria-hidden="true"><div className="h-full bg-brand" style={{ width: `${pct}%` }} /></div>
                                <span className="w-10 text-right text-xs tabular-nums text-muted">{pct}%</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === "students" ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div className={table.wrap}>
            <table className={`${table.table} ${table.stack}`}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Student</th>
                  <th className={table.th}>Progress</th>
                  {course.certificateEnabled ? <th className={table.th}>Certificate</th> : null}
                  <th className={table.th}>Joined</th>
                  <th className={table.th}>Last seen</th>
                  <th className={table.th}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {students.length === 0 ? <tr><td className={`${table.td} text-muted`} colSpan={course.certificateEnabled ? 6 : 5}>No students yet.</td></tr> : null}
                {students.map((s) => (
                  <tr key={s.id} className={table.row}>
                    <td className={`${table.td} min-w-0`} data-main="">
                      <Link href={`/s/${subAccountId}/contacts/${s.contactId}`} className="font-medium text-ink hover:underline">{s.name}</Link>
                      <p className="text-xs break-words text-muted">{s.email} · {s.source}{s.status === "revoked" ? " · access removed" : ""}</p>
                    </td>
                    <td className={table.td} data-label="Progress">{totalLessons ? Math.round((s.completed / totalLessons) * 100) : 0}%</td>
                    {course.certificateEnabled ? (
                      <td className={table.td} data-label="Certificate">
                        {s.certificateCode ? <a href={`/certificate/${formatCertificateCode(s.certificateCode)}`} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">View</a> : <span className="text-muted">—</span>}
                      </td>
                    ) : null}
                    <td className={`${table.td} text-muted`} data-label="Joined">{zoneTime(s.enrolledAt, ctx.subAccount.timezone, DATE)}</td>
                    <td className={`${table.td} text-muted`} data-label="Last seen">{s.lastSeenAt ? zoneTime(s.lastSeenAt, ctx.subAccount.timezone, DATE) : "—"}</td>
                    <td className={`${table.td} text-right`}>
                      <div className="flex flex-wrap items-start justify-end gap-1 max-sm:-ml-2 max-sm:justify-start">
                        {s.status === "active" ? (
                          <form action={previewStudentAction.bind(null, subAccountId, courseId, s.contactId)}>
                            <SubmitButton variant="ghost" size="sm" aria-label={`Preview the portal as ${s.name}`}>Preview</SubmitButton>
                          </form>
                        ) : null}
                        {s.status === "active" && s.email ? (
                          <ActionForm action={studentLinkAction.bind(null, subAccountId, courseId, s.email)}>
                            <SubmitButton variant="ghost" size="sm" aria-label={`Send sign-in link to ${s.name}`}>Send sign-in link</SubmitButton>
                          </ActionForm>
                        ) : null}
                        <ActionForm action={setEnrollmentAction.bind(null, subAccountId, courseId, s.id, s.status === "active" ? "revoked" : "active")}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`${s.status === "active" ? "Remove access" : "Restore access"} for ${s.name}`}>{s.status === "active" ? "Remove access" : "Restore"}</SubmitButton>
                        </ActionForm>
                        {canRemove && s.status === "active" ? <RemoveMemberButton subAccountId={subAccountId} contactId={s.contactId} name={s.name} back={`/s/${subAccountId}/learning/courses/${courseId}`} /> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-6">
            {canRemove ? <BlockedMembersCard subAccountId={subAccountId} blocked={blocked} timeZone={ctx.subAccount.timezone} back={`/s/${subAccountId}/learning/courses/${courseId}`} /> : null}
            <Card>
              <CardHeader title="Add a student" description="Creates the contact if they're new." />
              <CardBody>
                {course.status === "published" ? null : <p className="mb-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-ink">This course is a draft, so students can't open it and no invite is sent. Publish it in Settings first.</p>}
                <ActionForm action={enrollAction.bind(null, subAccountId, courseId)} resetOnSuccess className="space-y-3">
                  <Field label="Email" name="email" type="email" required />
                  <Field label="Name" name="name" hint="optional" />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="invite" defaultChecked className="mt-0.5 size-4" />
                    <span>Send them a sign-in link<span className="block text-xs text-muted">Sent from this account, with a link that works for 7 days.</span></span>
                  </label>
                  <SubmitButton size="sm">Give access</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Student portal" description="Where students sign in: they enter their email and get a sign-in link. Preview in the list shows the portal as that student sees it." />
              <CardBody><CopyLink url={await asUser(async (tx) => portalUrl(tx, course.portalId, await requestOrigin()))} qrName="Course portal" /></CardBody>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "settings" && manager ? (
        <div className="grid max-w-3xl gap-6">
          <Card data-testid="course-access">
            <CardHeader title="Who gets this course" description="Every way members get it, in one place. People you add on the Students tab, buyers and automations always get it." />
            <CardBody className="space-y-5">
              <p className="rounded-lg bg-canvas px-3 py-2 text-sm" data-testid="course-access-summary">
                {givenBy.length || course.unlockLevel || sellers.length ? (
                  <>
                    <span className="font-medium text-ink">Members get it: </span>
                    {[
                      ...givenBy.map((g) => `${g.communityName}: ${groupCourseRuleText(g).replace(/^Everyone in the group/, "everyone in it").replace(/^Unlocks/, "unlocks").replace(/^Buy now/, "buy now")}`),
                      ...(course.unlockLevel ? [`at community level ${course.unlockLevel}`] : []),
                      ...(sellers.length ? ["buy now"] : []),
                    ].join(" · ")}
                  </>
                ) : (
                  <><span className="font-medium text-ink">Private: </span>only people you add, buyers through a link and automations get it.</>
                )}
              </p>
              <section className="space-y-2">
                <h3 className="text-sm font-medium text-ink">Everyone in a group</h3>
                <p className="text-xs text-muted">{GROUP_COURSES_HELP}</p>
                {groups.length ? (
                  <div className="rounded-lg border border-line" data-testid="course-groups">
                    <ul className="divide-y divide-line">
                      {givenBy.length === 0 ? <li className="px-5 py-3 text-sm text-muted">No group gives this course yet.</li> : null}
                      {givenBy.map((a) => (
                        <GroupCourseRow key={a.communityId} subAccountId={subAccountId} communityId={a.communityId} courseId={courseId} title={a.communityName} rule={a.rule} level={a.level} afterDays={a.afterDays} opensOn={a.opensOn} />
                      ))}
                    </ul>
                    <AddGroupCourse subAccountId={subAccountId} courseId={courseId} options={groups.filter((g) => !givenBy.some((a) => a.communityId === g.id)).map((g) => ({ id: g.id, label: g.status === "published" ? g.name : `${g.name} (draft)` }))} />
                  </div>
                ) : (
                  <p className="text-sm text-muted">Create a group in your community first (Courses &amp; Community → Community).</p>
                )}
              </section>
              <section className="space-y-2">
                <h3 className="text-sm font-medium text-ink">At a community level</h3>
                <ActionForm action={setUnlockLevelAction.bind(null, subAccountId, courseId)} className="flex flex-wrap items-center gap-2">
                  <Select id="unlockLevel" name="unlockLevel" defaultValue={course.unlockLevel ? String(course.unlockLevel) : ""} aria-label="Unlock at a community level" className="h-9 w-auto">
                    <option value="">Off</option>
                    {(levels?.levels.filter((l) => l.level >= 2 && l.level <= 20) ?? [2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ level: n, name: `Level ${n}`, minPoints: LEVEL_POINTS[n - 1]! }))).map((l) => (
                      <option key={l.level} value={l.level}>Level {l.level}{l.name && l.name !== `Level ${l.level}` ? `: ${l.name}` : ""} ({l.minPoints.toLocaleString("en-IN")} points)</option>
                    ))}
                  </Select>
                  <SubmitButton variant="secondary" size="sm">Save level</SubmitButton>
                </ActionForm>
                <p className="text-xs text-muted">Members who reach this level in your community (points for posts, comments, likes and finished lessons) open the course themselves, free. It can still be sold.</p>
              </section>
              <section className="space-y-2">
                <h3 className="text-sm font-medium text-ink">Buy now</h3>
                {sellers.length ? (
                  <ul className="space-y-1 text-sm">
                    {sellers.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{p.name}</span>
                        <span className="text-muted">{formatMoney(p.amount, p.currency)}</span>
                        <a href={`/pay/${p.id}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">Open buy page</a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No product sells this course yet. <Link href={`/s/${subAccountId}/payments`} className="text-brand hover:underline">Create a product</Link> and pick this course under &ldquo;Gives access to course&rdquo;.</p>
                )}
              </section>
              {givenBy.length || course.unlockLevel ? (
                <section className="space-y-2 border-t border-line pt-4">
                  <h3 className="text-sm font-medium text-ink">Private</h3>
                  <ActionForm action={makePrivateAction.bind(null, subAccountId, courseId)} className="flex flex-wrap items-center gap-3">
                    <p className="flex-1 text-xs text-muted">Stop every group and level from giving, showing or unlocking it. People who got it only through a group lose it; everyone else keeps it.</p>
                    <SubmitButton variant="secondary" size="sm" confirm="Make this course private? Groups stop giving it and no level opens it. People who got it only through a group lose it.">Make private</SubmitButton>
                  </ActionForm>
                </section>
              ) : null}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <ActionForm action={updateCourseAction.bind(null, subAccountId, courseId)} className="space-y-4">
                <Field label="Course name" name="title" defaultValue={course.title} required />
                <div><Label htmlFor="desc">Description</Label><Textarea id="desc" name="description" rows={3} defaultValue={course.description ?? ""} /></div>
                <div>
                  <Label htmlFor="course-cover" hint="optional: upload one, pick one from the Library or paste an https:// link">Cover image</Label>
                  <MediaUrlInput kind="image" upload="lms_banners" id="course-cover" name="coverImageUrl" defaultValue={course.coverImageUrl ?? ""} placeholder="https://…" />
                </div>
                <div>
                  <Label htmlFor="status">Visibility</Label>
                  <Select id="status" name="status" defaultValue={course.status}>
                    <option value="draft">Draft (hidden from students)</option>
                    <option value="published">Published</option>
                  </Select>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="commentsEnabled" defaultChecked={course.commentsEnabled} className="mt-0.5 size-4" />
                  <span>Students can comment under lessons<span className="block text-xs text-muted">You reply and remove comments in the Comments tab.</span></span>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="lessonsInOrder" defaultChecked={course.lessonsInOrder} className="mt-0.5 size-4" />
                  <span>Lessons in order<span className="block text-xs text-muted">Each lesson opens once the one before it is complete (with a required quiz or assignment, once that is passed or approved).</span></span>
                </label>
                <div>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="unlockEmails" defaultChecked={course.unlockEmails} className="mt-0.5 size-4" aria-describedby="unlock-emails-hint" />
                    <span>Tell members when a module opens</span>
                  </label>
                  <p id="unlock-emails-hint" className="ml-6 text-xs text-muted">For modules on a drip schedule: members get an email and see it under the bell. They can turn the email off in My account.</p>
                </div>
                <div>
                  <Label htmlFor="videoCompletion">Lessons with a video</Label>
                  <Select id="videoCompletion" name="videoCompletion" defaultValue={course.videoCompletion}>
                    <option value="manual">Students mark them complete</option>
                    <option value="auto">Complete when the video ends</option>
                    <option value="required">Watch to the end, then mark complete</option>
                  </Select>
                  <p className="mt-1 text-xs text-muted">For YouTube videos and video files played in the lesson. A required quiz or assignment still decides.</p>
                </div>
                <div>
                  <Label htmlFor="completeAtPercent">Complete at a share watched</Label>
                  <Select id="completeAtPercent" name="completeAtPercent" defaultValue={course.completeAtPercent ? String(course.completeAtPercent) : ""}>
                    <option value="">Off</option>
                    {[50, 75, 80, 90, 95, 100].map((n) => (
                      <option key={n} value={n}>{n}% watched{n === 90 ? " (suggested)" : ""}</option>
                    ))}
                  </Select>
                  <p className="mt-1 text-xs text-muted">A video lesson counts as complete once members have really watched this much of it. Skipping ahead doesn&apos;t count.</p>
                </div>
                <fieldset className="space-y-3 rounded-lg border border-line p-4">
                  <legend className="px-1 text-sm font-medium text-ink">Certificate of completion</legend>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="certificateEnabled" defaultChecked={course.certificateEnabled} className="mt-0.5 size-4" />
                    <span>Give students a certificate when they finish every lesson<span className="block text-xs text-muted">Students who already finished get theirs straight away. Required quizzes must be passed. Each certificate has a link anyone can open to check it.</span></span>
                  </label>
                  <Field label="Signed by" name="certificateSigner" defaultValue={course.certificateSigner ?? ""} hint="optional, e.g. Dr. Nivetha, Founder" />
                </fieldset>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Bundle" description="Sell several courses as one. Students who get this course (bought, added by you, a subscription or an automation) also get every course you tick, and lose the ones only the bundle gave them when their access ends." />
            <CardBody>
              {course.inBundles.length ? (
                <p className="text-sm text-muted">
                  This course is in {course.inBundles.length === 1 ? "a bundle" : `${course.inBundles.length} bundles`}, so it can't be a bundle itself:{" "}
                  {course.inBundles.map((id, i) => (
                    <span key={id}>{i ? ", " : ""}<Link href={`/s/${subAccountId}/learning/courses/${id}?tab=settings`} className="text-brand hover:underline">{others.find((c) => c.id === id)?.title ?? "a bundle"}</Link></span>
                  ))}
                </p>
              ) : others.filter((c) => c.bundleCourses === 0).length === 0 ? (
                <p className="text-sm text-muted">Create the courses you want to include first.</p>
              ) : (
                <ActionForm action={setBundleAction.bind(null, subAccountId, courseId)} className="space-y-3">
                  <div className="space-y-2">
                    {others.filter((c) => c.bundleCourses === 0).map((c) => (
                      <label key={c.id} className="flex items-start gap-2 text-sm">
                        <input type="checkbox" name="courseIds" value={c.id} defaultChecked={course.bundleCourseIds.includes(c.id)} className="mt-0.5 size-4" />
                        <span>{c.title}<span className="block text-xs text-muted">{plural(c.lessons, "lesson")}{c.status === "published" ? "" : " · Draft, hidden from students until you publish it"}</span></span>
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted">Bundles can't include other bundles. Untick everything to make this a normal course again.</p>
                  <SubmitButton variant="secondary">Save bundle</SubmitButton>
                </ActionForm>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Discussion group" description="The course's group in your community. Students get it with the course and lose it if their access is revoked or their subscription ends." />
            <CardBody>
              {course.group ? (
                <p className="text-sm">
                  <Link href={`/s/${subAccountId}/learning/community/${course.group.id}`} className="font-medium text-brand hover:underline">{course.group.name}</Link>
                  {course.group.status === "published" ? null : <span className="text-muted"> · Draft</span>}
                  <span className="block text-xs text-muted">Unlink it or pick another group in that group's settings.</span>
                </p>
              ) : (
                <ActionForm action={createCourseGroupAction.bind(null, subAccountId, courseId)} className="flex flex-wrap items-center gap-3">
                  <span className="text-sm text-muted">This course has no group.</span>
                  <SubmitButton variant="secondary" size="sm">Create its group</SubmitButton>
                </ActionForm>
              )}
            </CardBody>
          </Card>
          {portals.length > 1 ? (
            <Card id="community">
              <CardHeader
                title="Community"
                description="The member portal this course is in. Moving it takes its group and its students with it: they become members of the other community. Links to groups and bundles in the old one are removed."
              />
              <CardBody>
                <ActionForm action={moveCourseAction.bind(null, subAccountId, courseId)} className="flex max-w-lg flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Label htmlFor="course-portal">Community</Label>
                    <Select id="course-portal" name="portalId" defaultValue={course.portalId} className="mt-1">
                      {portals.filter((p) => p.status === "active" || p.id === course.portalId).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}{p.status === "archived" ? " (archived)" : ""}</option>
                      ))}
                    </Select>
                  </div>
                  <SubmitButton variant="secondary" confirm="Move this course, its group and its students to that community?">Move</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Delete course" description={course.group ? "Removes all modules, lessons, enrollments and progress. Its discussion group stays, unlinked, unless you delete it too." : "Removes all modules, lessons, enrollments and progress."} />
            <CardBody>
              <ActionForm action={deleteCourseAction.bind(null, subAccountId, courseId)} className="space-y-3">
                {course.group ? (
                  <label className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" name="withGroup" className="mt-0.5 size-4 accent-brand" />
                    <span>
                      Also delete its group, “{course.group.name}”
                      <span className="block text-xs text-muted">With its posts and comments. Leave it unticked to keep the group in the community.</span>
                    </span>
                  </label>
                ) : null}
                <SubmitButton variant="danger" size="sm" confirm="Delete this course for good, with its lessons, and remove everyone's access? It can't be undone.">Delete course</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
      ) : null}
    </>
  );
}

const COMMENT_TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

function CommentLine({ subAccountId, courseId, comment, canEdit, lesson }: { subAccountId: string; courseId: string; comment: { id: string; body: string; createdAt: Date; author: { name: string; team: boolean; contactId: string | null } }; canEdit: boolean; lesson?: string }) {
  return (
    <div className="flex gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">
          {comment.author.contactId ? <Link href={`/s/${subAccountId}/contacts/${comment.author.contactId}`} className="font-medium text-ink hover:underline">{comment.author.name}</Link> : <span className="font-medium text-ink">{comment.author.name}</span>}
          {comment.author.team ? <Badge className="ml-1.5">Team</Badge> : null}
          {" · "}{COMMENT_TIME.format(comment.createdAt)}{lesson ? <> · on <span className="text-ink">{lesson}</span></> : null}
        </p>
        <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{comment.body}</p>
      </div>
      {canEdit ? (
        <ActionForm action={deleteCommentAction.bind(null, subAccountId, courseId, comment.id)}>
          <SubmitButton variant="ghost" size="sm" aria-label={`Remove comment by ${comment.author.name}`}>Remove</SubmitButton>
        </ActionForm>
      ) : null}
    </div>
  );
}
