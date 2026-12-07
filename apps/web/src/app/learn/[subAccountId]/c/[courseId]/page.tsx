import { formatCertificateCode, studentBundles, studentCertificate, studentCourse, studentCoursePreview, studentLesson, studentLevelUnlocks, studentLessonComments, videoEmbed, videoEndTrackable } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { isImageUrl } from "@asr/core/lesson-images";
import { ArrowLeft, Award, CheckCircle2, Circle, Download, Library, Lock, MessagesSquare, PlayCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { requirePortal } from "../../_ui/load";
import { LevelUnlock } from "../../_ui/level-unlock";
import { LOCKED_COURSE, Locked } from "../../_ui/locked";
import { PaidBanner, PortalShell } from "../../_ui/shell";
import { setLessonDoneAction } from "../../actions";
import { LessonComments } from "./lesson-comments";
import { AssignmentCard } from "./assignment-card";
import { QuizCard } from "./quiz-card";
import { LessonVideo, WatchToEnd } from "./lesson-video";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });

export default async function CoursePlayer({ params, searchParams }: { params: Promise<{ subAccountId: string; courseId: string }>; searchParams: Promise<{ l?: string; paid?: string }> }) {
  const { subAccountId, courseId } = await params;
  const portal = await requirePortal(subAccountId);
  const { contactId, home, color, space } = portal;
  const db = getDatabase();
  const [course, bundles] = await withService(db, async (tx) => [await studentCourse(tx, subAccountId, contactId, courseId), await studentBundles(tx, subAccountId)] as const);
  const info = space.courses.find((c) => c.id === courseId);
  // A bundle's included courses (published only), as the portal lists them.
  const included = (bundles[courseId] ?? []).map((id) => space.courses.find((c) => c.id === id)).filter((c) => c !== undefined);
  if (!course) {
    // Not bought (or access ended): the course card with its price and a Pay button.
    if (!info) notFound();
    // Lessons the team marked as a free preview: listed for everyone signed in, and one opens with ?l=.
    const sp = await searchParams;
    const [preview, levels] = await withService(db, async (tx) => [await studentCoursePreview(tx, subAccountId, contactId, courseId, sp.l), await studentLevelUnlocks(tx, subAccountId, contactId)] as const);
    const unlockAt = levels?.courses[courseId] ?? null;
    const shown = preview?.lesson ?? null;
    const shownEmbed = videoEmbed(shown?.video_url);
    return (
      <PortalShell sub={subAccountId} tab="learning" home={home}>
        <div className="mx-auto max-w-2xl space-y-4 px-4 py-5 sm:px-5">
          <Link href={`/learn/${subAccountId}/learning`} className="inline-flex items-center gap-1.5 text-sm text-black/60 hover:text-black"><ArrowLeft className="size-4" /> All courses</Link>
          {shown ? (
            <article className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5" aria-label="Free preview lesson">
              {shownEmbed && shownEmbed.kind !== "link" && shown.video_url ? <WrappedPlayer url={shown.video_url} title={shown.title} /> : null}
              <div className="space-y-4 p-5">
                <p className="text-xs font-semibold tracking-wide uppercase" style={{ color }}>Free preview</p>
                <h1 className="text-xl font-bold">{shown.title}</h1>
                {shownEmbed?.kind === "link" ? <a href={shownEmbed.href} target="_blank" rel="noopener noreferrer" className="font-medium underline" style={{ color }}>Watch the video</a> : null}
                {shown.body ? <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-black/80">{shown.body}</div> : null}
                {shown.attachments.filter((a) => isImageUrl(a.url)).map((a) => (
                  // eslint-disable-next-line @next/next/no-img-element -- client images from any https host
                  <img key={a.url} src={a.url} alt={a.name} loading="lazy" className="w-full rounded-xl" />
                ))}
                {shown.attachments.some((a) => !isImageUrl(a.url)) ? (
                  <div className="flex flex-wrap gap-2">
                    {shown.attachments.filter((a) => !isImageUrl(a.url)).map((a) => (
                      <a key={a.url} href={a.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 px-3 py-1.5 text-sm hover:bg-black/5"><Download className="size-4" /> {a.name}</a>
                    ))}
                  </div>
                ) : null}
              </div>
            </article>
          ) : null}
          <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
            <div className="aspect-video bg-cover bg-center" style={info.cover_image_url ? { backgroundImage: `url(${JSON.stringify(info.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }} />
            <div className="p-5">
              <h1 className="text-xl font-bold">{info.title}</h1>
              {info.description ? <p className="mt-1 text-sm whitespace-pre-wrap text-black/65">{info.description}</p> : null}
              <p className="mt-2 text-xs text-black/50">{included.length ? `Bundle of ${included.length} courses` : `${info.lessons} ${info.lessons === 1 ? "lesson" : "lessons"}`}{info.group_id ? " · comes with its discussion group" : ""}</p>
              {included.length ? (
                <ul className="mt-3 space-y-1 text-sm">
                  {included.map((c) => <li key={c.id} className="flex items-center gap-2"><Library className="size-4 shrink-0" style={{ color }} />{c.title}<span className="text-black/45">· {plural(c.lessons, "lesson")}</span></li>)}
                </ul>
              ) : null}
            </div>
          </div>
          {preview?.lessons.length ? (
            <nav className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/5" aria-label="Free preview lessons">
              <p className="px-2 pb-1 text-sm font-semibold">Watch free</p>
              <ul>
                {preview.lessons.map((l) => (
                  <li key={l.id}>
                    <Link href={`/learn/${subAccountId}/c/${courseId}?l=${l.id}`} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/5 ${l.id === shown?.id ? "bg-black/5 font-medium" : ""}`}>
                      <PlayCircle className="size-4 shrink-0" style={{ color }} />
                      <span className="truncate">{l.title}</span>
                      <span className="ml-auto shrink-0 truncate text-xs text-black/45">{l.module_title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
          {unlockAt && levels ? <LevelUnlock sub={subAccountId} courseId={courseId} at={unlockAt} level={levels.level} points={levels.points} color={color} /> : null}
          {unlockAt && !info.offers.length ? null : <Locked sub={subAccountId} message={LOCKED_COURSE} offers={info.offers} from={`/learn/${subAccountId}/c/${courseId}`} color={color} business={home.business_name} />}
        </div>
      </PortalShell>
    );
  }
  // Lessons the student can open now: their module has opened and, with lessons in order, the ones before are complete.
  const unlockedLessons = course.modules.flatMap((m) => m.lessons.filter((l) => l.open));
  const sp = await searchParams;
  const requested = sp.l;
  const groupOpen = !!info?.group_id && space.groups.some((g) => g.id === info.group_id && g.access);
  const firstOpen = unlockedLessons.find((l) => !l.completed) ?? unlockedLessons[0];
  const lessonId = requested ?? firstOpen?.id;
  const lesson = lessonId ? await withService(db, (tx) => studentLesson(tx, subAccountId, contactId, lessonId)) : null;
  const all = course.modules.flatMap((m) => m.lessons);
  const done = all.filter((l) => l.completed).length;
  const idx = unlockedLessons.findIndex((l) => l.id === lesson?.id);
  const next = idx >= 0 ? unlockedLessons[idx + 1] : undefined;
  const embed = videoEmbed(lesson?.video_url);
  // "Lessons with a video" (docs/COURSES.md "Completing with the video"): only players that tell us the video ended.
  const followVideo = !!lesson && embed?.kind !== "link" && videoEndTrackable(lesson.video_url);
  const doneForm = lesson ? (
    <form action={setLessonDoneAction.bind(null, subAccountId, courseId, lesson.id, !lesson.completed)}>
      <button className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: lesson.completed ? "#16a34a" : color }}>
        <CheckCircle2 className="size-4" /> {lesson.completed ? "Completed" : "Mark as complete"}
      </button>
    </form>
  ) : null;
  const finished = all.length > 0 && done === all.length;
  const comments = lesson ? await withService(db, (tx) => studentLessonComments(tx, subAccountId, contactId, lesson.id)) : null;
  const certificate = finished ? await withService(db, (tx) => studentCertificate(tx, subAccountId, contactId, courseId)) : null;

  return (
    <PortalShell sub={subAccountId} tab="learning" home={home} wide>
      <div className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-5">
          <Link href={`/learn/${subAccountId}/learning`} className="text-black/50 hover:text-black" aria-label="All courses"><ArrowLeft className="size-5" /></Link>
          <p className="min-w-0 truncate font-semibold">{course.title}</p>
          {groupOpen ? (
            <Link href={`/learn/${subAccountId}/groups/${info!.group_id}`} className="ml-auto inline-flex shrink-0 items-center gap-1 text-sm text-black/60 hover:text-black">
              <MessagesSquare className="size-4" /> <span className="hidden sm:inline">Discussion</span>
            </Link>
          ) : null}
          <p className={`${groupOpen ? "" : "ml-auto "}shrink-0 text-sm text-black/50`}>{included.length && all.length === 0 ? `${included.length} courses` : `${done}/${all.length} done`}</p>
        </div>
        <div className="h-1 bg-black/5"><div className="h-full" style={{ width: `${all.length ? (done / all.length) * 100 : 0}%`, backgroundColor: color }} /></div>
      </div>
      {sp.paid === "1" ? <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-5"><PaidBanner show what="this course and its group" /></div> : null}
      {finished ? (
        <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-5">
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <Award className="size-6 shrink-0" style={{ color }} />
            <p className="min-w-0 flex-1 font-medium">You finished {course.title}. Well done!</p>
            {certificate ? (
              <a href={`/certificate/${formatCertificateCode(certificate)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white" style={{ backgroundColor: color }}>
                View your certificate
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
      {included.length ? (
        <div className="mx-auto max-w-6xl space-y-3 px-4 pt-5 sm:px-5">
          <h2 className="font-semibold">Included in this bundle</h2>
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3">
            {included.map((c) => {
              const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
              return (
                <Link key={c.id} href={`/learn/${subAccountId}/c/${c.id}`} className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5 transition hover:shadow-md">
                  <div className="aspect-video bg-cover bg-center" style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { background: `linear-gradient(135deg, ${color}33, ${color}0d)` }} />
                  <div className="p-4">
                    <p className="font-semibold">{c.title}</p>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5"><div className="h-full" style={{ width: `${pct}%`, backgroundColor: color }} /></div>
                    <p className="mt-1.5 text-xs text-black/50">{c.completed} of {c.lessons} lessons · {pct}%</p>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      ) : null}
      {included.length && all.length === 0 ? null : (
      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-5 lg:grid-cols-[300px_minmax(0,1fr)]">
        <nav className="order-2 space-y-4 lg:order-1" aria-label="Course outline">
          {course.modules.map((m) => (
            <div key={m.id} className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/5">
              <p className="px-2 pb-1 text-sm font-semibold">{m.title}</p>
              {!m.unlocked ? <p className="flex items-center gap-1.5 px-2 pb-1 text-xs text-black/50"><Lock className="size-3" /> Opens on {DATE.format(new Date(m.unlock_at))}</p> : null}
              <ul>
                {m.lessons.map((l) => (
                  <li key={l.id}>
                    {l.open ? (
                      <Link href={`/learn/${subAccountId}/c/${courseId}?l=${l.id}`} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/5 ${l.id === lesson?.id ? "bg-black/5 font-medium" : ""}`}>
                        {l.completed ? <CheckCircle2 className="size-4 shrink-0" style={{ color }} /> : <Circle className="size-4 shrink-0 text-black/25" />}
                        <span className="truncate">{l.title}</span>
                      </Link>
                    ) : (
                      <span className="flex items-center gap-2 px-2 py-1.5 text-sm text-black/40" title={m.unlocked ? "Complete the lessons before this one to open it" : undefined}><Lock className="size-3.5 shrink-0" /><span className="truncate">{l.title}</span></span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <section className="order-1 lg:order-2">
          {lesson ? (
            <div className="space-y-6">
            <article className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
              {embed && embed.kind !== "link" && lesson.video_url ? (
                <LessonVideo
                  key={lesson.id}
                  url={lesson.video_url}
                  title={lesson.title}
                  subAccountId={subAccountId}
                  resumeAt={followVideo ? lesson.resume_at : 0}
                  lessonId={lesson.id}
                  complete={followVideo && course.video_completion === "auto" && !lesson.completed && !lesson.quiz?.required && !lesson.assignment?.required ? setLessonDoneAction.bind(null, subAccountId, courseId, lesson.id, true) : undefined}
                />
              ) : null}
              <div className="space-y-4 p-6">
                <h1 className="text-2xl font-bold">{lesson.title}</h1>
                {embed?.kind === "link" ? <a href={embed.href} target="_blank" rel="noopener noreferrer" className="font-medium underline" style={{ color }}>Watch the video</a> : null}
                {lesson.body ? <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-black/80">{lesson.body}</div> : null}
                {lesson.attachments.filter((a) => isImageUrl(a.url)).map((a) => (
                  // eslint-disable-next-line @next/next/no-img-element -- client images from any https host
                  <img key={a.url} src={a.url} alt={a.name} loading="lazy" className="w-full rounded-xl" />
                ))}
                {lesson.attachments.some((a) => !isImageUrl(a.url)) ? (
                  <div className="flex flex-wrap gap-2">
                    {lesson.attachments.filter((a) => !isImageUrl(a.url)).map((a) => (
                      <a key={a.url} href={a.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 px-3 py-1.5 text-sm hover:bg-black/5"><Download className="size-4" /> {a.name}</a>
                    ))}
                  </div>
                ) : null}
                {lesson.quiz ? <QuizCard key={lesson.id} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} quiz={lesson.quiz} color={color} /> : null}
                {lesson.assignment ? <AssignmentCard key={`a-${lesson.id}`} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} assignment={lesson.assignment} color={color} /> : null}
                <div className="flex flex-wrap items-center gap-3 border-t border-black/5 pt-4">
                  {lesson.quiz?.required && !lesson.completed ? (
                    <p className="text-sm text-black/55">Pass the quiz to complete this lesson.</p>
                  ) : lesson.assignment?.required && !lesson.completed ? (
                    <p className="text-sm text-black/55">Your assignment needs to be approved to complete this lesson.</p>
                  ) : followVideo && course.video_completion === "required" && !lesson.completed ? (
                    <WatchToEnd key={lesson.id} lessonId={lesson.id}>{doneForm}</WatchToEnd>
                  ) : (
                    doneForm
                  )}
                  {next ? (
                    <Link href={`/learn/${subAccountId}/c/${courseId}?l=${next.id}`} className="text-sm font-medium hover:underline">Next: {next.title} →</Link>
                  ) : course.lessons_in_order && !lesson.completed && all.findIndex((l) => l.id === lesson.id) < all.length - 1 ? (
                    <p className="text-sm text-black/55">Complete this lesson to open the next one.</p>
                  ) : null}
                </div>
              </div>
            </article>
            {comments ? <LessonComments key={lesson.id} subAccountId={subAccountId} courseId={courseId} lessonId={lesson.id} comments={comments} color={color} /> : null}
            </div>
          ) : (
            <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">{unlockedLessons.length ? "This lesson isn't available yet." : "Lessons will appear here soon."}</p>
          )}
        </section>
      </div>
      )}
    </PortalShell>
  );
}
