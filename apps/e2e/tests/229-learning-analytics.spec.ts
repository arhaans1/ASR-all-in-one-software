import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// Courses & Community → Analytics (docs/COURSES.md "Analytics"): the overview's numbers and heatmap, each course's
// numbers, completion bands, and a lesson's watch funnel and retention curve.
test("analytics: overview, course table, lesson watch numbers and retention", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Analytics");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Glazing 101");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("tara")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Tara Menon");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // A video lesson; she watched its first half and visited today.
  await db`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, video_url)
    select m.agency_id, m.sub_account_id, m.course_id, m.id, 'Dipping', 'https://youtu.be/dQw4w9WgXcQ' from course_modules m where m.course_id = ${courseId} limit 1`;
  const [row] = await db<{ enrollment_id: string; lesson_id: string; agency_id: string; contact_id: string }[]>`
    select e.id as enrollment_id, l.id as lesson_id, e.agency_id, e.contact_id from course_enrollments e
    join course_lessons l on l.course_id = e.course_id where e.course_id = ${courseId} order by l.position limit 1`;
  await db`insert into lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, seconds_watched, max_position, last_position, duration_seconds, coverage, percent_watched)
    values (${row!.agency_id}, ${subAccountId}, ${row!.enrollment_id}, ${row!.lesson_id}, 300, 300, 300, 600, ${"1".repeat(50) + "0".repeat(50)}, 50)`;
  await db`insert into portal_visits (agency_id, sub_account_id, contact_id, day) values (${row!.agency_id}, ${subAccountId}, ${row!.contact_id}, (now() at time zone 'Asia/Kolkata')::date)`;

  await page.goto(`/s/${subAccountId}/learning`);
  await page.getByRole("link", { name: "Analytics" }).click();
  await page.waitForURL(/learning\/analytics$/);
  const a = page.getByTestId("learning-analytics");
  await expect(a.getByText("Members", { exact: true })).toBeVisible();
  await expect(a.getByText("Active in the last 7 days")).toBeVisible();
  await expect(a.getByText(/Busiest: \w{3} around/)).toBeVisible();

  await a.getByRole("link", { name: "Courses" }).click();
  await page.waitForURL(/view=courses/);
  const courses = page.getByTestId("course-analytics");
  await expect(courses.getByRole("row", { name: /Glazing 101/ })).toContainText("1");
  const lessons = page.getByTestId("lesson-analytics");
  await expect(lessons.locator("tbody tr").first()).toContainText("50%");
  await expect(lessons.locator("tbody tr").first()).toContainText("1 · 1 · 0 · 0");
  await expect(lessons.locator("tbody tr").first()).toContainText("5.0");
  await expect(page.getByText(/^Where viewers stop: /)).toBeVisible();
  await expect(page.getByText("1 viewer.", { exact: false })).toBeVisible();
});
