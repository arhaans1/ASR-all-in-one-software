import { canManage, listCourses } from "@asr/core";
import { Globe, GraduationCap, Layers, PlayCircle, Users } from "lucide-react";
import Link from "next/link";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { OpenPortalButton } from "@/components/open-portal-button";
import { Badge, EmptyState, Field, PageHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createCourseAction } from "./actions";
import { BuildCourseWithAi } from "./build-with-ai";
import { plural } from "@/lib/plural";

export const metadata = { title: "Courses" };

export default async function CoursesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const courseList = startLoading(asUser((tx) => listCourses(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "courses");
  const list = await courseList();
  const create = canManage(ctx.level) ? (
    <div className="flex flex-wrap gap-2">
      <BuildCourseWithAi subAccountId={subAccountId} />
      <FormDialog trigger="New course" title="New course" description="Add modules and lessons next. Videos are embedded from YouTube, Vimeo, Bunny, Loom or Google Drive." action={createCourseAction.bind(null, subAccountId)} submitLabel="Create course">
        <Field label="Course name" name="title" required autoFocus placeholder="e.g. Conceive Naturally in 90 Days" />
      </FormDialog>
    </div>
  ) : null;
  return (
    <>
      <PageHeader
        title="Courses"
        description="Online courses with a student portal. Students sign in with a link sent from your email account."
        actions={
          <div className="flex flex-wrap gap-2">
            <OpenPortalButton subAccountId={subAccountId} />
            {create}
          </div>
        }
      />
      {list.length ? (
        <div className="mb-6 flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-xs sm:flex-row sm:items-center">
          <div className="flex items-center gap-3 sm:w-56 sm:shrink-0">
            <span className="grid size-9 place-items-center rounded-lg bg-brand/10 text-brand"><Globe className="size-4" aria-hidden /></span>
            <div>
              <p className="text-sm font-medium text-ink">Student portal</p>
              <p className="text-xs text-muted">Where students sign in</p>
            </div>
          </div>
          <div className="min-w-0 flex-1"><CopyLink url={`${await requestOrigin()}/learn/${subAccountId}`} /></div>
        </div>
      ) : null}
      {list.length === 0 ? (
        <EmptyState icon={GraduationCap} title="No courses yet" action={create}>Create a course, add lessons, then give students access manually, on payment or with an automation.</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <Link key={c.id} href={`/s/${subAccountId}/courses/${c.id}`} className="group flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xs transition hover:border-brand/40 hover:shadow-sm">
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
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
