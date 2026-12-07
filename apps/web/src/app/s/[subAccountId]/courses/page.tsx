import { canManage, listCourses } from "@asr/core";
import { GraduationCap } from "lucide-react";
import Link from "next/link";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, EmptyState, Field, PageHeader } from "@/components/ui";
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
      <PageHeader title="Courses" description="Online courses with a student portal. Students sign in with a link sent from your email account." actions={create} />
      {list.length ? (
        <Card className="mb-6 p-4 text-sm">
          <p className="mb-1.5 font-medium text-ink">Student portal</p>
          <CopyLink url={`${await requestOrigin()}/learn/${subAccountId}`} />
        </Card>
      ) : null}
      {list.length === 0 ? (
        <EmptyState icon={GraduationCap} title="No courses yet" action={create}>Create a course, add lessons, then give students access manually, on payment or with an automation.</EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <Link key={c.id} href={`/s/${subAccountId}/courses/${c.id}`} className="group overflow-hidden rounded-xl border border-line bg-surface hover:border-brand/40">
              <div className="aspect-video bg-gradient-to-br from-brand/20 to-brand/5 bg-cover bg-center" style={c.coverImageUrl ? { backgroundImage: `url(${JSON.stringify(c.coverImageUrl)})` } : undefined} />
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-ink group-hover:underline">{c.title}</p>
                  {c.status === "published" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}
                </div>
                <p className="mt-1 text-xs text-muted">{c.bundleCourses ? `Bundle · ${plural(c.bundleCourses, "course")}` : plural(c.lessons, "lesson")} · {plural(c.students, "student")}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
