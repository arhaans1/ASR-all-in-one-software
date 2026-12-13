import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// docs/COURSES.md "Unlock at a level": a course members open themselves, free, once their community level gets there.
test("unlock at a level: the course shows points to go, then an Unlock button that gives access; course Progress tab", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Levels");
  // A student with a published starter course of five lessons.
  const email = `${unique("meena")}@gmail.com`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Meena', ${email}) returning id`;
  const [starter] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Starter', 'published') returning id`;
  const [m] = await db<{ id: string }[]>`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subAccountId}, ${starter!.id}, 'Week 1') returning id`;
  const lessons = await db<{ id: string }[]>`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, position)
    select ${agencyId}, ${subAccountId}, ${starter!.id}, ${m!.id}, 'Lesson ' || n, n from generate_series(1, 5) n returning id`;
  const [enr] = await db<{ id: string }[]>`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${starter!.id}, ${c!.id}) returning id`;

  // The team sets "VIP masterclass" to unlock at level 2.
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("VIP masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const vipId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Course saved.")).toBeVisible();
  // The level is in "Who gets this course", with every other way in.
  const access = page.getByTestId("course-access");
  await expect(access.getByTestId("course-access-summary")).toContainText("Private: only people you add");
  await access.getByLabel("Unlock at a community level").selectOption("2");
  await access.getByRole("button", { name: "Save level" }).click();
  await expect(page.getByText("Saved. Members open the course themselves at level 2.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Unlock at a community level")).toHaveValue("2");
  await expect(page.getByTestId("course-access-summary")).toContainText("at community level 2");

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/learning`);
  await expect(student.locator("[data-level-unlock]")).toHaveText("Free at level 2");
  await student.goto(`/learn/${subAccountId}/c/${vipId}`);
  const box = student.getByRole("region", { name: "Unlock with your level" });
  await expect(box).toContainText("Reach level 2 in the community to open this course for free. You're level 1: 5 points to go.");
  await expect(box.getByRole("button", { name: "Unlock this course" })).toHaveCount(0);

  // Five finished lessons later (a point each), they're level 2.
  for (const l of lessons) await db`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${agencyId}, ${subAccountId}, ${enr!.id}, ${l.id})`;
  await student.goto(`/learn/${subAccountId}/learning`);
  await expect(student.locator("[data-level-unlock]")).toHaveText("Unlock free: you've reached level 2");
  await student.goto(`/learn/${subAccountId}/c/${vipId}`);
  await student.getByRole("button", { name: "Unlock this course" }).click();
  await expect(student).toHaveURL(new RegExp(`/c/${vipId}\\?unlocked=1`));
  await expect(student.getByRole("region", { name: "Unlock with your level" })).toHaveCount(0);
  await expect(student.getByText("Please purchase to access this course and group.")).toHaveCount(0);
  const [e] = await db<{ source: string; status: string }[]>`select source, status from course_enrollments where course_id = ${vipId} and contact_id = ${c!.id}`;
  expect(e).toEqual({ source: "level", status: "active" });

  // docs/COURSES.md "Progress": the starter course's students and lessons.
  await page.goto(`/s/${subAccountId}/courses/${starter!.id}?tab=progress`);
  const progress = page.locator("[data-course-progress]");
  await expect(progress).toContainText("Students1");
  await expect(progress).toContainText("Finished1100% did every lesson");
  await expect(progress).toContainText("Average progress100%");
  await expect(page.locator('[data-progress-lesson="Lesson 3"] td').nth(2)).toHaveText("1");
});
