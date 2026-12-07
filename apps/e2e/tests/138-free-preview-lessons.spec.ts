import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("free preview lessons: a student without the course watches the free lesson, paid lessons stay locked", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Preview");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Fertility Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // One free lesson, one paid lesson.
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  let sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Welcome to the course");
  await sheet.getByLabel("Lesson notes").fill("Here is what we'll cover together.");
  await sheet.getByLabel(/Free preview/).check();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Your cycle, day by day");
  await sheet.getByLabel("Lesson notes").fill("Paid lesson notes.");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  // The student signs in with access, which then ends: the course is locked for them again.
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await db`update course_enrollments set status = 'revoked' where course_id = ${courseId}`;

  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByText("Please purchase to access this course and group.")).toBeVisible();
  const free = student.getByRole("navigation", { name: "Free preview lessons" });
  await expect(free.getByRole("link")).toHaveCount(1);
  await free.getByRole("link", { name: /Welcome to the course/ }).click();
  const lesson = student.getByRole("article", { name: "Free preview lesson" });
  await expect(lesson.getByRole("heading", { name: "Welcome to the course" })).toBeVisible();
  await expect(lesson.getByText("Here is what we'll cover together.")).toBeVisible();
  await expect(student.getByText("Paid lesson notes.")).toHaveCount(0);

  // A paid lesson's id opens nothing.
  const [paid] = await db`select id from course_lessons where course_id = ${courseId} and not free_preview`;
  await student.goto(`/learn/${subAccountId}/c/${courseId}?l=${paid!.id}`);
  await expect(student.getByRole("article", { name: "Free preview lesson" })).toHaveCount(0);
  await expect(student.getByText("Paid lesson notes.")).toHaveCount(0);
});
