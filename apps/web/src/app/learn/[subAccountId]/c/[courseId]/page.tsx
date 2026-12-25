import { firstLessonToOpen, formatCertificateCode, lessonFilesForPage, lessonVideoLink, portalWords, studentLessonFiles, studentBundles, studentCertificate, studentCourse, studentCoursePreview, studentLesson, studentApps, studentLevelUnlocks, studentLessonComments, studentMemberLevels, videoEmbed, videoEndTrackable } from "@asr/core";
import { isLibraryAttachment, shownAttachments, type LessonAttachment, type StudentLessonFile } from "@asr/core/lesson-images";
import { ArrowLeft, Award, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Circle, Download, Library, Lock, MessagesSquare, PlayCircle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { levelLooksFor, requirePortal } from "../../_ui/load";
import { LevelUnlock } from "../../_ui/level-unlock";
import { LOCKED_COURSE, Locked } from "../../_ui/locked";
import { PaidBanner, PortalShell } from "../../_ui/shell";
import { PortalCanvas, sectionTitle } from "../../_ui/ui";
import { setLessonDoneAction } from "../../actions";
import { nameBadgesFor } from "../../_ui/name-badges";
import { LessonComments } from "./lesson-comments";
import { AssignmentCard } from "./assignment-card";
import { QuizCard } from "./quiz-card";
import { LessonVideo, WatchToEnd } from "./lesson-video";
import { ModuleBanner } from "./module-banner";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { DraftBadge } from "../../_ui/draft-badge";
import { AppCards } from "../../_ui/apps/app-cards";
import { portalBase, portalIdOf } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });

export default async function CoursePlayer({ params, searchParams }: { params: Promise<{ subAccountId: string; courseId: string }>; searchParams: Promise<{ l?: string; paid?: string }> }) {
  const { subAccountId, courseId } = await params;
  const base = await portalBase(subAccountId);
  const portal = await requirePortal(subAccountId, `/c/${courseId}`);
  const { contactId, home, color, space } = portal;
  const [course, bundles] = await portalTx(async (tx) => [await studentCourse(tx, subAccountId, contactId, courseId), await studentBundles(tx, subAccountId)] as const);
  const info = space.courses.find((c) => c.id === courseId);
  // Only this portal's courses (docs/MULTI-PORTAL.md): a course of the account's other portal isn't here.
  if (!info) notFound();
  // A bundle's included courses (published only), as the portal lists them.
  const included = (bundles[courseId] ?? []).map((id) => space.courses.find((c) => c.id === id)).filter((c) => c !== undefined);
  if (!course) {
    // Not bought (or access ended): the course card with its price and a Pay button.
    // Lessons the team marked as a free preview: listed for everyone signed in, and one opens with ?l=.
    const sp = await searchParams;
    const [preview, levels] = await portalTx(async (tx) => [await studentCoursePreview(tx, subAccountId, contactId, courseId, sp.l), await studentLevelUnlocks(tx, subAccountId, contactId)] as const);
    const unlockAt = levels?.courses[courseId] ?? null;
    const previewLesson = preview?.lesson ?? null;
    // A Library video plays from a signed link to its private copy (docs/COURSES.md "Private lesson videos").
    const shown = previewLesson ? { ...previewLesson, video_url: await lessonVideoLink(subAccountId, previewLesson.video_url) } : null;
    // Library files on the lesson: only the ones still in the Library, through the download route (docs/COURSES.md "Library files as downloads").
    const previewFiles = shown ? await lessonFiles(subAccountId, contactId, shown.id, shown.attachments) : null;
    const shownEmbed = videoEmbed(shown?.video_url);
    return (
      <PortalShell sub={subAccountId} tab="learning" home={home}>
        <PortalCanvas width="max-w-2xl" className="space-y-4">
          <Link href={`${base}/learning`} className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-black"><ArrowLeft className="size-4" /> All courses</Link>
          {shown ? (
            <article className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" aria-label="Free preview lesson">
              {shownEmbed && shownEmbed.kind !== "link" && shown.video_url ? <WrappedPlayer url={shown.video_url} title={shown.title} /> : null}
              <div className="space-y-4 p-5">
                <p className="text-[13px] font-semibold tracking-wide uppercase" style={{ color: "var(--primary-ink)" }}>Free preview</p>
                <h1 className="text-2xl leading-tight font-bold">{shown.title}</h1>
                {shownEmbed?.kind === "link" ? <a href={shownEmbed.href} target="_blank" rel="noopener noreferrer" className="font-medium underline" style={{ color: "var(--primary-ink)" }}>Watch the video</a> : null}
                {shown.body ? <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-[var(--text-soft)]">{shown.body}</div> : null}
                <LessonAttachments items={shownAttachments(shown.attachments, previewFiles, (file) => `${base}/lesson-file?lesson=${shown.id}&file=${file}`)} />
              </div>
            </article>
          ) : null}
          <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            <div className="aspect-video bg-cover bg-center" style={info.cover_image_url ? { backgroundImage: `url(${JSON.stringify(info.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }} />
            <div className="p-5">
              <h1 className="text-2xl leading-tight font-bold">{info.title}</h1>
              {info.description ? <p className="mt-1.5 text-[15px] whitespace-pre-wrap text-[var(--text-soft)]">{info.description}</p> : null}
              <p className="mt-2 text-[13px] text-[var(--muted)]">{included.length ? `Bundle of ${included.length} courses` : `${info.lessons} ${info.lessons === 1 ? "lesson" : "lessons"}`}{info.group_id ? " · comes with its discussion group" : ""}</p>
              {included.length ? (
                <ul className="mt-3 space-y-1 text-sm">
                  {included.map((c) => <li key={c.id} className="flex items-center gap-2"><Library className="size-4 shrink-0" style={{ color: "var(--primary-ink)" }} />{c.title}<span className="text-[var(--muted)]">· {plural(c.lessons, "lesson")}</span></li>)}
                </ul>
              ) : null}
            </div>
          </div>
          {preview?.lessons.length ? (
            <nav className="rounded-2xl bg-white p-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" aria-label="Free preview lessons">
              <p className="px-2 pb-1 text-sm font-semibold">Watch free</p>
              <ul>
                {preview.lessons.map((l) => (
                  <li key={l.id}>
                    <Link href={`${base}/c/${courseId}?l=${l.id}`} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/5 ${l.id === shown?.id ? "bg-black/5 font-medium" : ""}`}>
                      <PlayCircle className="size-4 shrink-0" style={{ color: "var(--primary-ink)" }} />
                      <span className="truncate">{l.title}</span>
                      <span className="ml-auto shrink-0 truncate text-[13px] text-[var(--muted)]">{l.module_title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
          {unlockAt && levels ? <LevelUnlock sub={subAccountId} courseId={courseId} at={unlockAt} level={levels.level} points={levels.points} color={color} /> : null}
          {unlockAt && !info.offers.length ? null : <Locked sub={subAccountId} message={LOCKED_COURSE} offers={info.offers} from={`/learn/${await portalIdOf(subAccountId)}/c/${courseId}`} color={color} business={home.business_name} />}
        </PortalCanvas>
      </PortalShell>
    );
  }
  // Lessons the student can open now: their module has opened and, with lessons in order, the ones before are complete.
  const unlockedLessons = course.modules.flatMap((m) => m.lessons.filter((l) => l.open));
  const sp = await searchParams;
  const requested = sp.l;
  const groupOpen = !!info?.group_id && space.groups.some((g) => g.id === info.group_id && g.access);
  const firstOpen = firstLessonToOpen(unlockedLessons);
  const lessonId = requested ?? firstOpen?.id;
  const lesson = lessonId ? await portalTx((tx) => studentLesson(tx, subAccountId, contactId, lessonId)) : null;
  // Only after the member's own read of the lesson: a Library video becomes a signed link to its private copy, one per
  // lesson open (docs/COURSES.md "Private lesson videos"); other videos stay as they are. Made alongside the lesson's
  // comments, so the link costs no extra wait.
  const [comments, videoUrl, files, courseApps, looks] = await Promise.all([
    lesson
      ? portalTx(async (tx) => {
          const list = await studentLessonComments(tx, subAccountId, contactId, lesson.id);
          const levels = list?.length ? await studentMemberLevels(tx, subAccountId, list.flatMap((c) => [c, ...c.replies]).map((c) => c.author.contact_id)).catch(() => ({})) : {};
          return list ? { list, levels: levels as Record<string, number> } : null;
        })
      : null,
    lesson ? lessonVideoLink(subAccountId, lesson.video_url) : null,
    lesson ? lessonFiles(subAccountId, contactId, lesson.id, lesson.attachments) : null,
    // The community's mini apps placed in courses (docs/COMMUNITY.md "Mini apps"); never blocks the lesson.
    portalTx((tx) => studentApps(tx, subAccountId, contactId, "courses")).catch(() => []),
    levelLooksFor(subAccountId),
  ]);

  const all = course.modules.flatMap((m) => m.lessons);
  const done = all.filter((l) => l.completed).length;
  const idx = unlockedLessons.findIndex((l) => l.id === lesson?.id);
  const next = idx >= 0 ? unlockedLessons[idx + 1] : undefined;
  const prev = idx > 0 ? unlockedLessons[idx - 1] : undefined;
  const embed = videoEmbed(videoUrl);
  // "Lessons with a video" (docs/COURSES.md "Completing with the video"): only players that tell us the video ended.
  const followVideo = !!lesson && embed?.kind !== "link" && videoEndTrackable(videoUrl);
  const doneForm = lesson ? (
    <form action={setLessonDoneAction.bind(null, subAccountId, courseId, lesson.id, !lesson.completed)}>
      <button
        className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold shadow-sm transition sm:w-auto ${lesson.completed ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100" : "text-white hover:opacity-90"}`}
        style={lesson.completed ? undefined : { backgroundColor: color }}
      >
        <CheckCircle2 className="size-4" /> {lesson.completed ? "Completed" : "Mark as complete"}
      </button>
    </form>
  ) : null;
  const finished = all.length > 0 && done === all.length;
  const certificate = finished ? await portalTx((tx) => studentCertificate(tx, subAccountId, contactId, courseId)) : null;

  const pctDone = all.length ? Math.round((done / all.length) * 100) : 0;
  const position = lesson ? all.findIndex((l) => l.id === lesson.id) + 1 : 0;
  const lessonModule = lesson ? course.modules.find((m) => m.lessons.some((l) => l.id === lesson.id)) : undefined;
  return (
    <PortalShell sub={subAccountId} tab="learning" home={home} wide>
      <PortalCanvas width="max-w-6xl" className="space-y-6">
      {sp.paid === "1" ? <PaidBanner show what="this course and its group" /> : null}
      {finished ? (
        <div>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl p-4 text-white shadow-sm" style={{ backgroundColor: color }}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/20"><Award className="size-5" /></span>
            <p className="min-w-0 flex-1 font-semibold">You finished {course.title}. Well done!</p>
            {certificate ? (
              <a href={`/certificate/${formatCertificateCode(certificate)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--primary-ink)] shadow-sm hover:opacity-90">
                View your certificate
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
      {included.length ? (
        <div className="space-y-3">
          <h2 className={sectionTitle}>Included in this bundle</h2>
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3">
            {included.map((c) => {
              const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
              return (
                <Link key={c.id} href={`${base}/c/${c.id}`} className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] transition hover:shadow-md">
                  <div className="aspect-video bg-cover bg-center" style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }} />
                  <div className="p-4">
                    <p className="text-[17px] leading-snug font-semibold">{c.title}</p>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} /></div>
                    <p className="mt-1.5 text-[13px] text-[var(--muted)]">{c.completed} of {c.lessons} lessons · {pct}%</p>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      ) : null}
      {included.length && all.length === 0 ? null : (
      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)]">
        <nav id="course-outline" className="order-2 scroll-mt-28 lg:order-1" aria-label="Course outline">
          <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] lg:sticky lg:top-28">
            <div className="border-b border-black/5 p-4">
              <Link href={`${base}/learning`} className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--muted)] hover:text-black"><ArrowLeft className="size-3.5" /> All courses</Link>
              <p className="mt-2 text-lg leading-snug font-semibold">{course.title}{course.status === "draft" ? <DraftBadge className="ml-2 align-middle" /> : null}</p>
              <div className="mt-3 flex items-center gap-2">
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full transition-all" style={{ width: `${pctDone}%`, backgroundColor: color }} /></div>
                <span className="text-[13px] font-semibold tabular-nums">{pctDone}%</span>
              </div>
              <p className="mt-1.5 flex items-center justify-between text-[13px] text-[var(--muted)]">
                <span>{included.length && all.length === 0 ? `${included.length} courses` : `${done}/${all.length} done`}</span>
                {groupOpen ? (
                  <Link href={`${base}/groups/${info!.group_id}`} className="inline-flex items-center gap-1 font-medium hover:text-black">
                    <MessagesSquare className="size-3.5" /> Discussion
                  </Link>
                ) : null}
              </p>
            </div>
            <div className="max-h-[calc(100vh-16rem)] divide-y divide-black/5 overflow-y-auto">
              {course.modules.filter((m) => m.lessons.length > 0).map((m, mi) => {
                const mDone = m.lessons.filter((l) => l.completed).length;
                const start = firstLessonToOpen(m.lessons);
                return (
                  <details key={m.id} open={course.modules.length <= 6 || !lessonModule || lessonModule.id === m.id} className="group/m">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 hover:bg-black/[0.02] [&::-webkit-details-marker]:hidden">
                      <ChevronDown className="size-4 shrink-0 -rotate-90 text-[var(--muted)] transition group-open/m:rotate-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold">{m.title}</span>
                        {!m.unlocked ? (
                          <span className="flex items-center gap-1 text-[13px] text-[var(--muted)]"><Lock className="size-3" /> Opens on {DATE.format(new Date(m.unlock_at))}</span>
                        ) : (
                          <span className="text-[13px] text-[var(--muted)]">{m.title.toLowerCase().startsWith("module") ? "" : `Module ${mi + 1} · `}{mDone} of {m.lessons.length}</span>
                        )}
                      </span>
                    </summary>
                    {m.thumbnail_url?.startsWith("https://") ? (
                      // The module's own image as its header; it opens the module's next lesson (docs/COURSES.md "Module images").
                      <ModuleBanner image={m.thumbnail_url} href={start ? `${base}/c/${courseId}?l=${start.id}` : null} label={start ? `Open ${m.title}: ${start.title}` : m.title} current={!!start && start.id === lesson?.id} />
                    ) : null}
                    <ul className="pb-2">
                      {m.lessons.map((l) => {
                        const on = l.id === lesson?.id;
                        return (
                          <li key={l.id}>
                            {l.open ? (
                              <Link
                                href={`${base}/c/${courseId}?l=${l.id}`}
                                aria-current={on ? "page" : undefined}
                                className={`flex items-center gap-2.5 border-l-[3px] py-2 pr-4 pl-[calc(1rem-3px)] text-sm transition ${on ? "bg-black/[0.035] font-medium" : "border-transparent text-[var(--text-soft)] hover:bg-black/[0.025]"}`}
                                style={on ? { borderColor: color } : undefined}
                              >
                                {l.completed ? <CheckCircle2 className="size-4 shrink-0" style={{ color: "var(--primary-ink)" }} /> : on ? <PlayCircle className="size-4 shrink-0" style={{ color: "var(--primary-ink)" }} /> : <Circle className="size-4 shrink-0 text-[var(--muted)]" />}
                                <LessonThumb url={l.thumbnail_url} />
                                <span className="truncate">{l.title}</span>
                              </Link>
                            ) : (
                              <span
                                className="flex items-center gap-2.5 py-2 pr-4 pl-4 text-sm text-[var(--muted)]"
                                data-reward-locked={l.reward_lock ? "true" : undefined}
                                title={
                                  l.reward_lock
                                    ? l.reward_lock.reward
                                      ? `Opens at ${l.reward_lock.reward.min_points.toLocaleString("en-IN")} points (you have ${l.reward_lock.my_points.toLocaleString("en-IN")})`
                                      : "Opens with a points reward"
                                    : m.unlocked
                                      ? "Complete the lessons before this one to open it"
                                      : undefined
                                }
                              >
                                <Lock className="size-3.5 shrink-0" />
                                <LessonThumb url={l.thumbnail_url} dim />
                                <span className="truncate">{l.title}</span>
                                {l.reward_lock?.reward ? <span className="ml-auto shrink-0 text-[13px]">{l.reward_lock.reward.min_points.toLocaleString("en-IN")} pts</span> : null}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                );
              })}
            </div>
          </div>
        </nav>
        <section id="course-lesson" className="order-1 min-w-0 scroll-mt-28 lg:order-2">
          {/* Phones: the outline sits under the lesson, so the way back and the lesson count come first. */}
          <div className="mb-3 flex items-center justify-between gap-3 lg:hidden">
            <Link href={`${base}/learning`} className="-ml-1 inline-flex h-11 min-w-0 items-center gap-1.5 px-1 text-sm font-medium text-[var(--muted)] hover:text-black">
              <ArrowLeft className="size-4 shrink-0" aria-hidden="true" /> <span className="truncate">{course.title}</span>
            </Link>
            <a href="#course-outline" className="inline-flex h-9 shrink-0 items-center rounded-full bg-white px-3 text-[13px] font-medium text-[var(--text-soft)] ring-1 ring-black/10 tabular-nums">
              {done}/{all.length} lessons
            </a>
          </div>
          {lesson ? (
            <div className="space-y-6">
            <article className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              {embed && embed.kind !== "link" && videoUrl ? (
                <LessonVideo
                  key={lesson.id}
                  url={videoUrl}
                  title={lesson.title}
                  subAccountId={subAccountId}
                  resumeAt={followVideo ? lesson.resume_at : 0}
                  lessonId={lesson.id}
                  complete={followVideo && course.video_completion === "auto" && !lesson.completed && !lesson.quiz?.required && !lesson.assignment?.required ? setLessonDoneAction.bind(null, subAccountId, courseId, lesson.id, true) : undefined}
                />
              ) : null}
              <div className="space-y-5 p-5 sm:p-7">
                <div>
                  <p className="text-[13px] font-semibold tracking-wide uppercase" style={{ color: "var(--primary-ink)" }}>
                    {lessonModule ? `${lessonModule.title} · ` : ""}Lesson {position} of {all.length}
                  </p>
                  <h1 className="mt-1.5 text-2xl leading-tight font-bold tracking-tight sm:text-[28px]">{lesson.title}</h1>
                </div>
                {embed?.kind === "link" ? <a href={embed.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: color }}><PlayCircle className="size-4" /> Watch the video</a> : null}
                {lesson.body ? <div className="text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--text-soft)]">{lesson.body}</div> : null}
                <LessonAttachments heading items={shownAttachments(lesson.attachments, files, (file) => `${base}/lesson-file?lesson=${lesson.id}&file=${file}`)} />
                {lesson.quiz ? <QuizCard key={lesson.id} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} quiz={lesson.quiz} color={color} /> : null}
                {lesson.assignment ? <AssignmentCard key={`a-${lesson.id}`} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} assignment={lesson.assignment} color={color} team={portalWords(home.branding).team} base={base} preview={portal.preview} /> : null}
                <div className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 sm:flex-row sm:flex-wrap sm:items-center">
                  {lesson.quiz?.required && !lesson.completed ? (
                    <p className="text-sm text-[var(--muted)]">Pass the quiz to complete this lesson.</p>
                  ) : lesson.assignment?.required && !lesson.completed ? (
                    <p className="text-sm text-[var(--muted)]">Your assignment needs to be approved to complete this lesson.</p>
                  ) : followVideo && course.video_completion === "required" && !lesson.completed ? (
                    <WatchToEnd key={lesson.id} lessonId={lesson.id}>{doneForm}</WatchToEnd>
                  ) : (
                    doneForm
                  )}
                  <div data-lesson-nav className="grid min-w-0 grid-cols-2 gap-2 sm:ml-auto sm:flex sm:items-center">
                    {prev ? (
                      <Link href={`${base}/c/${courseId}?l=${prev.id}`} aria-label={`Previous: ${prev.title}`} className={`inline-flex h-11 items-center justify-center gap-1 rounded-xl px-3 text-sm font-medium text-[var(--text-soft)] ring-1 ring-black/10 hover:bg-black/[0.03] hover:text-black ${next ? "" : "col-span-2"}`}>
                        <ChevronLeft className="size-4" /> Previous
                      </Link>
                    ) : null}
                    {next ? (
                      <Link href={`${base}/c/${courseId}?l=${next.id}`} aria-label={`Next: ${next.title}`} className={`inline-flex h-11 min-w-0 items-center justify-center gap-1 rounded-xl px-3 text-sm font-medium ring-1 ring-black/10 hover:bg-black/[0.03] sm:max-w-[16rem] ${prev ? "" : "col-span-2"}`}>
                        <span className="truncate"><span className="sm:hidden">Next lesson</span><span className="hidden sm:inline">Next: {next.title}</span></span> <ChevronRight className="size-4 shrink-0" />
                      </Link>
                    ) : course.lessons_in_order && !lesson.completed && all.findIndex((l) => l.id === lesson.id) < all.length - 1 ? (
                      <p className="col-span-2 text-sm text-[var(--muted)]">Complete this lesson to open the next one.</p>
                    ) : null}
                  </div>
                </div>
              </div>
            </article>
            {comments ? <LessonComments key={lesson.id} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} comments={comments.list} levels={comments.levels} earned={nameBadgesFor(subAccountId, comments.list.flatMap((c) => [c, ...c.replies]).map((c) => c.author.contact_id))} looks={looks.levels} color={color} teamBadge={portalWords(home.branding).TeamBadge} /> : null}
            {courseApps.length ? (
              <section aria-labelledby="course-apps" data-course-apps className="space-y-2.5">
                <h2 id="course-apps" className={sectionTitle}>Apps for this course</h2>
                <AppCards base={base} apps={courseApps} from={courseId} />
              </section>
            ) : null}
            </div>
          ) : (
            <div className="rounded-2xl bg-white p-10 text-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              <Lock className="mx-auto size-8 text-[var(--muted)]" aria-hidden="true" />
              <p className="mt-3 text-[var(--muted)]">{unlockedLessons.length ? "This lesson isn't available yet." : "Lessons will appear here soon."}</p>
            </div>
          )}
        </section>
      </div>
      )}
      </PortalCanvas>
    </PortalShell>
  );
}

/**
 * A lesson's Library files that are still in the Library (names and types only), after the member's own read of the
 * lesson. Lessons without Library files skip the extra read.
 */
async function lessonFiles(subAccountId: string, contactId: string, lessonId: string, attachments: LessonAttachment[]): Promise<Record<string, StudentLessonFile>> {
  if (!attachments.some(isLibraryAttachment)) return {};
  return lessonFilesForPage(await portalTx((tx) => studentLessonFiles(tx, subAccountId, contactId, lessonId)));
}

/** A lesson's pictures (shown in the lesson) and downloads. Library files go through the portal's download route. */
function LessonAttachments({ items, heading }: { items: ReturnType<typeof shownAttachments>; heading?: boolean }) {
  const images = items.filter((a) => a.image);
  const downloads = items.filter((a) => !a.image);
  return (
    <>
      {images.map((a) => (
        // eslint-disable-next-line @next/next/no-img-element -- client images from any https host, or the lesson-file route
        <img key={a.key} src={a.href} alt={a.name} loading="lazy" className="w-full rounded-xl" />
      ))}
      {downloads.length ? (
        <div data-lesson-downloads>
          {heading ? <p className="mb-2 text-[13px] font-semibold tracking-wide text-[var(--muted)] uppercase">Resources</p> : null}
          <div className="flex flex-wrap gap-2">
            {downloads.map((a) => (
              <a
                key={a.key}
                href={a.href}
                {...(a.library ? { "data-library-download": "" } : { target: "_blank", rel: "noopener noreferrer" })}
                className="inline-flex max-w-full items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium ring-1 ring-black/10 hover:bg-black/[0.03]"
              >
                <Download className="size-4 shrink-0 text-[var(--muted)]" aria-hidden="true" /> <span className="truncate">{a.name}</span>
                {a.type ? <span className="shrink-0 text-[13px] font-normal text-[var(--muted)]">{a.type}</span> : null}
              </a>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** A lesson's optional thumbnail in the lesson list (docs/COURSES.md "Lesson thumbnails"). */
function LessonThumb({ url, dim }: { url: string | null | undefined; dim?: boolean }) {
  if (!url || !url.startsWith("https://")) return null;
  return <span data-lesson-thumb aria-hidden="true" className={`aspect-video w-14 shrink-0 rounded bg-black/[0.04] bg-cover bg-center ring-1 ring-black/5 ${dim ? "opacity-50" : ""}`} style={{ backgroundImage: `url(${JSON.stringify(url)})` }} />;
}
