import { courseLessonProgress, getCourse, toCsv } from "@asr/core";
import { notFound } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { asUser } from "@/lib/session";
import { requireLearning } from "../../access";

/**
 * "Export lesson progress" on Analytics → Courses → a course (docs/COURSES.md "Analytics"): one row per student with
 * access now, one column per lesson ("Done 2026-12-01" or "40% watched"). Read as the person (RLS); streamed.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  const courseId = z.uuid().safeParse(request.nextUrl.searchParams.get("course"));
  if (!ctx.courses || !courseId.success) notFound();
  const data = await asUser(async (tx) => {
    const course = await getCourse(tx, subAccountId, courseId.data);
    return course ? { course, progress: await courseLessonProgress(tx, subAccountId, courseId.data) } : null;
  });
  if (!data) notFound();
  const { course, progress } = data;

  const day = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.subAccount.timezone || "Asia/Kolkata" });
  const header = ["Name", "Email", "Got access", "Lessons done", "Progress %", ...progress.lessons.map((l) => `${l.moduleTitle} / ${l.title}`)];
  const total = progress.lessons.length;
  const row = (s: (typeof progress.students)[number]) => {
    const done = s.cells.filter((c) => c.completedAt).length;
    return [
      s.name,
      s.email,
      day.format(s.enrolledAt),
      done,
      total ? Math.round((done / total) * 100) : "",
      ...s.cells.map((c) => (c.completedAt ? `Done ${day.format(c.completedAt)}` : c.watched != null ? `${c.watched}% watched` : "")),
    ];
  };

  const encoder = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`﻿${toCsv([header])}`));
    },
    pull(controller) {
      if (i >= progress.students.length) return controller.close();
      const batch = progress.students.slice(i, i + 500);
      i += batch.length;
      controller.enqueue(encoder.encode(`\r\n${toCsv(batch.map(row))}`));
    },
  });
  const slug = course.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "course";
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-lesson-progress-${day.format(new Date())}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
