import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("course drip: a module opens on a date; with lessons in order each lesson opens once the one before is complete", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Drip");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Fertility Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Module 1: two lessons. Module 2 ("Live week") opens on a date next year.
  for (const title of ["Start here", "Your cycle"]) {
    await page.getByRole("button", { name: "Add lesson" }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Title").fill(title);
    await sheet.getByRole("button", { name: "Save lesson" }).click();
    await expect(sheet).toBeHidden();
  }
  await page.getByRole("button", { name: "Add module" }).click();
  const names = page.getByLabel("Module name");
  await expect(names).toHaveCount(2);
  await names.nth(1).fill("Live week");
  await names.nth(1).blur();
  await page.getByRole("button", { name: "Add lesson" }).nth(1).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Live Q&A");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await page.getByLabel("When Live week opens").selectOption("date");
  const date = page.getByLabel("Live week opens on");
  await expect(date).toBeVisible();
  const year = new Date().getFullYear() + 1;
  await date.fill(`${year}-01-15`);
  await date.blur();
  await expect.poll(async () => (await db`select drip_on::text as d from course_modules where course_id = ${courseId} and title = 'Live week'`)[0]?.d).toBe(`${year}-01-15`);

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByLabel(/Lessons in order/).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The student: only the first lesson is open; the dated module shows when it opens.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const outline = student.getByRole("navigation", { name: "Course outline" });
  await expect(outline.getByRole("link", { name: "Start here" })).toBeVisible();
  await expect(outline.getByRole("link", { name: "Your cycle" })).toHaveCount(0);
  await expect(outline.getByText(`Opens on 15 Jan ${year}`)).toBeVisible();
  await expect(student.getByText("Complete this lesson to open the next one.")).toBeVisible();

  await student.getByRole("button", { name: "Mark as complete" }).click();
  await expect(outline.getByRole("link", { name: "Your cycle" })).toBeVisible();
  await outline.getByRole("link", { name: "Your cycle" }).click();
  await expect(student.getByRole("heading", { level: 1, name: "Your cycle" })).toBeVisible();
  await expect(outline.getByRole("link", { name: "Live Q&A" })).toHaveCount(0);
});
