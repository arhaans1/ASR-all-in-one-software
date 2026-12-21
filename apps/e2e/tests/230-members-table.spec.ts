import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// Members & access's table (docs/COURSES.md "Members table"): every count (behind "All columns"), sorting by a column, the CSV export, and a
// course's lesson-by-lesson progress export from Analytics.
test("members table: counts, sort, CSV export and lesson progress export", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Roster");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Throwing bowls");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  await db`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, video_url)
    select m.agency_id, m.sub_account_id, m.course_id, m.id, 'Trimming', 'https://youtu.be/dQw4w9WgXcQ' from course_modules m where m.course_id = ${courseId} limit 1`;
  for (const name of ["Meera Iyer", "Arjun Rao"]) {
    await page.getByRole("main").getByRole("link", { name: "Students" }).click();
    await page.getByLabel("Email").fill(`${unique(name.split(" ")[0]!.toLowerCase())}@gmail.com`);
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Give access" }).click();
    await expect(page.getByText(name)).toBeVisible();
  }

  // Meera completed the lesson after watching 12 minutes of it, and opened the portal on two days.
  const [row] = await db<{ enrollment_id: string; lesson_id: string; agency_id: string; contact_id: string }[]>`
    select e.id as enrollment_id, l.id as lesson_id, e.agency_id, e.contact_id from course_enrollments e
    join contacts c on c.id = e.contact_id join course_lessons l on l.course_id = e.course_id
    where e.course_id = ${courseId} and c.first_name = 'Meera' limit 1`;
  await db`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${row!.agency_id}, ${subAccountId}, ${row!.enrollment_id}, ${row!.lesson_id})`;
  await db`insert into lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, seconds_watched, max_position, last_position, duration_seconds, coverage, percent_watched)
    values (${row!.agency_id}, ${subAccountId}, ${row!.enrollment_id}, ${row!.lesson_id}, 720, 780, 780, 800, ${"1".repeat(97) + "000"}, 97)`;
  // Days in the account's time zone, as the table counts them (the lesson's completion is today there too, even when
  // the database's UTC date is still yesterday).
  await db`insert into portal_visits (agency_id, sub_account_id, contact_id, day)
    select ${row!.agency_id}, ${subAccountId}, ${row!.contact_id}, (now() at time zone coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'))::date - d
    from sub_accounts s, (values (0), (1)) as x(d) where s.id = ${subAccountId}`;

  await page.goto(`/s/${subAccountId}/learning/members`);
  const table = page.getByTestId("portal-members");
  const meera = table.locator("tr[data-member]", { hasText: "Meera Iyer" });
  // The counts are behind "All columns", which the browser remembers.
  await expect(meera.locator('[data-col="watch"]')).toHaveCount(0);
  await table.getByTestId("members-all-columns").click();
  await expect(meera.locator('[data-col="courses-done"]')).toHaveText("1");
  await expect(meera.locator('[data-col="modules"]')).toHaveText("1");
  await expect(meera.locator('[data-col="lessons"]')).toHaveText("1");
  await expect(meera.locator('[data-col="watch"]')).toHaveText("12m");
  await expect(meera.locator('[data-col="active-days"]')).toHaveText("2");
  // The lesson (1), its module (3) and the course (10) make 14 points: level 2.
  await expect(meera.locator('[data-col="level"]')).toHaveText("2");
  await expect(table.locator("tr[data-member]", { hasText: "Arjun Rao" }).locator('[data-col="watch"]')).toHaveText("—");
  await page.reload();
  await expect(meera.locator('[data-col="watch"]')).toHaveText("12m");

  // Sort by name, A to Z, then Z to A.
  await table.locator('[data-sort="name"]').click();
  await page.waitForURL(/sort=name&dir=asc/);
  await expect(table.locator("tr[data-member]").first()).toContainText("Arjun Rao");
  await table.locator('[data-sort="name"]').click();
  await page.waitForURL(/sort=name&dir=desc/);
  await expect(table.locator("tr[data-member]").first()).toContainText("Meera Iyer");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("members-export").click()]);
  const csv = await readFile((await download.path())!, "utf8");
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  expect(lines[0]).toContain("Courses completed,Modules completed,Lessons completed,Progress %,Watch time (minutes)");
  expect(lines[1]).toMatch(/^Meera Iyer,/);
  expect(lines[1]).toContain(",1,1,1,1,100,12,");
  expect(lines).toHaveLength(3);

  await page.goto(`/s/${subAccountId}/learning/analytics?view=courses&course=${courseId}`);
  const [lessonCsv] = await Promise.all([page.waitForEvent("download"), page.getByTestId("lesson-progress-export").click()]);
  const progress = (await readFile((await lessonCsv.path())!, "utf8")).replace(/^﻿/, "").split("\r\n");
  expect(progress[0]).toMatch(/^Name,Email,Got access,Lessons done,Progress %,.*\/ Trimming$/);
  expect(progress.find((l) => l.startsWith("Meera Iyer"))).toMatch(/,1,100,Done \d{4}-\d{2}-\d{2}$/);
  expect(progress.find((l) => l.startsWith("Arjun Rao"))).toBeTruthy();
});
