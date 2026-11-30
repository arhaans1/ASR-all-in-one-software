import { studentCourse, studentHome, studentLesson, videoEmbed } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ArrowLeft, CheckCircle2, Circle, Download, Lock } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentStudent } from "@/lib/learn";
import { setLessonDoneAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });

export default async function CoursePlayer({ params, searchParams }: { params: Promise<{ subAccountId: string; courseId: string }>; searchParams: Promise<{ l?: string }> }) {
  const { subAccountId, courseId } = await params;
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(`/learn/${subAccountId}`);
  const db = getDatabase();
  const [course, home] = await Promise.all([withService(db, (tx) => studentCourse(tx, subAccountId, contactId, courseId)), withService(db, (tx) => studentHome(tx, subAccountId, contactId))]);
  if (!course) notFound();
  const unlockedLessons = course.modules.filter((m) => m.unlocked).flatMap((m) => m.lessons);
  const requested = (await searchParams).l;
  const firstOpen = unlockedLessons.find((l) => !l.completed) ?? unlockedLessons[0];
  const lessonId = requested ?? firstOpen?.id;
  const lesson = lessonId ? await withService(db, (tx) => studentLesson(tx, subAccountId, contactId, lessonId)) : null;
  const all = course.modules.flatMap((m) => m.lessons);
  const done = all.filter((l) => l.completed).length;
  const color = home?.branding?.primaryColor ?? "#4f46e5";
  const idx = unlockedLessons.findIndex((l) => l.id === lesson?.id);
  const next = idx >= 0 ? unlockedLessons[idx + 1] : undefined;
  const embed = videoEmbed(lesson?.video_url);

  return (
    <main className="min-h-screen bg-[#f6f6f8] text-[#0b0b10]">
      <header className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-3">
          <Link href={`/learn/${subAccountId}`} className="text-black/50 hover:text-black" aria-label="All courses"><ArrowLeft className="size-5" /></Link>
          <p className="truncate font-semibold">{course.title}</p>
          <p className="ml-auto shrink-0 text-sm text-black/50">{done}/{all.length} done</p>
        </div>
        <div className="h-1 bg-black/5"><div className="h-full" style={{ width: `${all.length ? (done / all.length) * 100 : 0}%`, backgroundColor: color }} /></div>
      </header>
      <div className="mx-auto grid max-w-6xl gap-6 px-5 py-6 lg:grid-cols-[300px_minmax(0,1fr)]">
        <nav className="order-2 space-y-4 lg:order-1" aria-label="Course outline">
          {course.modules.map((m) => (
            <div key={m.id} className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/5">
              <p className="px-2 pb-1 text-sm font-semibold">{m.title}</p>
              {!m.unlocked ? <p className="flex items-center gap-1.5 px-2 pb-1 text-xs text-black/50"><Lock className="size-3" /> Opens on {DATE.format(new Date(m.unlock_at))}</p> : null}
              <ul>
                {m.lessons.map((l) => (
                  <li key={l.id}>
                    {m.unlocked ? (
                      <Link href={`/learn/${subAccountId}/c/${courseId}?l=${l.id}`} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/5 ${l.id === lesson?.id ? "bg-black/5 font-medium" : ""}`}>
                        {l.completed ? <CheckCircle2 className="size-4 shrink-0" style={{ color }} /> : <Circle className="size-4 shrink-0 text-black/25" />}
                        <span className="truncate">{l.title}</span>
                      </Link>
                    ) : (
                      <span className="flex items-center gap-2 px-2 py-1.5 text-sm text-black/40"><Lock className="size-3.5 shrink-0" /><span className="truncate">{l.title}</span></span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <section className="order-1 lg:order-2">
          {lesson ? (
            <article className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
              {embed?.kind === "iframe" ? <iframe src={embed.src} title={lesson.title} className="aspect-video w-full bg-black" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowFullScreen /> : null}
              {embed?.kind === "video" ? <video src={embed.src} controls className="aspect-video w-full bg-black" /> : null}
              <div className="space-y-4 p-6">
                <h1 className="text-2xl font-bold">{lesson.title}</h1>
                {embed?.kind === "link" ? <a href={embed.href} target="_blank" rel="noopener noreferrer" className="font-medium underline" style={{ color }}>Watch the video</a> : null}
                {lesson.body ? <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-black/80">{lesson.body}</div> : null}
                {lesson.attachments.length ? (
                  <div className="flex flex-wrap gap-2">
                    {lesson.attachments.map((a) => (
                      <a key={a.url} href={a.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 px-3 py-1.5 text-sm hover:bg-black/5"><Download className="size-4" /> {a.name}</a>
                    ))}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-3 border-t border-black/5 pt-4">
                  <form action={setLessonDoneAction.bind(null, subAccountId, courseId, lesson.id, !lesson.completed)}>
                    <button className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: lesson.completed ? "#16a34a" : color }}>
                      <CheckCircle2 className="size-4" /> {lesson.completed ? "Completed" : "Mark as complete"}
                    </button>
                  </form>
                  {next ? <Link href={`/learn/${subAccountId}/c/${courseId}?l=${next.id}`} className="text-sm font-medium hover:underline">Next: {next.title} →</Link> : null}
                </div>
              </div>
            </article>
          ) : (
            <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">{unlockedLessons.length ? "This lesson isn't available yet." : "Lessons will appear here soon."}</p>
          )}
        </section>
      </div>
    </main>
  );
}
