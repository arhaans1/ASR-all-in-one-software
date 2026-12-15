import { canManage, listCourses } from "@asr/core";
import { GraduationCap, Layers, PlayCircle, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field } from "@/components/ui";
import { asPortalUser, learningPortals } from "@/lib/learning-portal";
import { requireModule } from "@/lib/session";
import { createCourseAction } from "./actions";
import { BuildCourseWithAi } from "./build-with-ai";
import { plural } from "@/lib/plural";

export const metadata = { title: "Courses · Courses & Community" };

export default async function CoursesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "courses");
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM").
  const { portal } = await learningPortals(subAccountId);
  const list = await asPortalUser(portal.id, (tx) => listCourses(tx, subAccountId));
  const create = canManage(ctx.level) ? (
    <div className="flex flex-wrap gap-2">
      <BuildCourseWithAi subAccountId={subAccountId} />
      <FormDialog trigger="New course" title="New course" description="Add modules and lessons next. Lesson videos can be files from your Library, or links from YouTube, Vimeo, Bunny, Loom or Google Drive." action={createCourseAction.bind(null, subAccountId)} submitLabel="Create course">
        <Field label="Course name" name="title" required autoFocus placeholder="e.g. Conceive Naturally in 90 Days" />
      </FormDialog>
    </div>
  ) : null;
  return (
    <>
      {/* The Courses tab (docs/COURSES.md "Courses & Community area"); the portal's link is on Overview. */}
      {create && list.length ? <div className="mb-4 flex justify-end">{create}</div> : null}
      {list.length === 0 ? (
        <EmptyState icon={GraduationCap} title="No courses yet" action={create}>Create a course, add lessons, then give students access manually, on payment or with an automation.</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <Link key={c.id} href={`/s/${subAccountId}/learning/courses/${c.id}`} className="group flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xs transition hover:border-brand/40 hover:shadow-sm">
              <div className="relative grid aspect-video place-items-center bg-gradient-to-br from-brand/20 to-brand/5 bg-cover bg-center" style={c.coverImageUrl ? { backgroundImage: `url(${JSON.stringify(c.coverImageUrl)})` } : undefined}>
                {c.coverImageUrl ? null : c.bundleCourses ? <Layers className="size-8 text-brand/50" aria-hidden /> : <GraduationCap className="size-8 text-brand/50" aria-hidden />}
                <span className="absolute top-3 right-3">{c.status === "published" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}</span>
              </div>
              <div className="flex flex-1 flex-col p-4">
                <p className="font-medium text-ink group-hover:text-brand">{c.title}</p>
                <div className="mt-auto flex items-center gap-4 pt-3 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    {c.bundleCourses ? <Layers className="size-3.5" aria-hidden /> : <PlayCircle className="size-3.5" aria-hidden />}
                    {c.bundleCourses ? `Bundle · ${plural(c.bundleCourses, "course")}` : plural(c.lessons, "lesson")}
                  </span>
                  <span className="inline-flex items-center gap-1.5"><Users className="size-3.5" aria-hidden />{plural(c.students, "student")}</span>
                  {c.completion != null && !c.bundleCourses ? <span className="ml-auto tabular-nums" title="Average completion">{Math.round(Number(c.completion) * 100)}% done</span> : null}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
