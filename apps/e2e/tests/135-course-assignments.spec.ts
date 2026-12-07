import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("course assignments: a student hands in an answer, the team asks for changes, then approves it and the lesson completes", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Assign");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Fertility Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A lesson with a required assignment.
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Track your cycle");
  await sheet.getByRole("button", { name: "Add assignment" }).click();
  await sheet.getByLabel("What should students do?").fill("Write down your last three cycle lengths.");
  await sheet.getByLabel(/Must be approved to complete the lesson/).check();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Assignment", { exact: true })).toBeVisible();

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The student can't mark it complete; they hand in an answer.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByText("Write down your last three cycle lengths.")).toBeVisible();
  await expect(student.getByRole("button", { name: "Mark as complete" })).toHaveCount(0);
  await student.getByLabel("Your answer").fill("28, 30 and 29 days");
  await student.getByRole("button", { name: "Hand in" }).click();
  await expect(student.getByText("Waiting for the team to review it.")).toBeVisible();

  // The team asks for changes.
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=assignments`);
  await expect(page.getByText("28, 30 and 29 days")).toBeVisible();
  await page.getByLabel("Decision").selectOption("changes");
  await page.getByLabel("Feedback").fill("Add the start dates too.");
  await page.getByRole("button", { name: "Save review for Asha Nair" }).click();
  await expect(page.getByText("Review saved.")).toBeVisible();

  // The student sees the feedback (and a bell notification) and hands it in again.
  await student.goto(`/learn/${subAccountId}/notifications`);
  await expect(student.getByText(/Your assignment on Track your cycle needs changes/)).toBeVisible();
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByText("Add the start dates too.")).toBeVisible();
  await student.getByLabel("Your answer").fill("28 (1 Oct), 30 (29 Oct), 29 (28 Nov)");
  await student.getByRole("button", { name: "Hand in again" }).click();
  await expect(student.getByText("Waiting for the team to review it.")).toBeVisible();

  // Approved: the lesson is complete.
  await page.reload();
  await expect(page.getByText("28 (1 Oct), 30 (29 Oct), 29 (28 Nov)")).toBeVisible();
  await page.getByLabel("Decision").selectOption("approved");
  await page.getByRole("button", { name: "Save review for Asha Nair" }).click();
  await expect(page.getByText("Review saved.")).toBeVisible();
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  const [done] = await db`select count(*)::int as n from lesson_progress p join course_enrollments e on e.id = p.enrollment_id where e.course_id = ${courseId}`;
  expect(done!.n).toBe(1);
  await student.reload();
  await expect(student.getByRole("button", { name: "Completed" })).toBeVisible();
  await expect(student.getByLabel("Your answer")).toHaveCount(0);
});
