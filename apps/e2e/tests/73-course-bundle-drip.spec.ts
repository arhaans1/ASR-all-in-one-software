import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

async function newCourse(page: Page, subAccountId: string, title: string, lesson: string) {
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill(title);
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const id = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await addLesson(page, lesson);
  return id;
}

async function addLesson(page: Page, title: string, moduleIndex = 0) {
  await page.getByRole("button", { name: "Add lesson" }).nth(moduleIndex).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill(title);
  await sheet.getByLabel("Lesson notes").fill(`About ${title}.`);
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
}

async function publish(page: Page, subAccountId: string, courseId: string) {
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=settings`);
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
}

test("Course bundle, drip and lesson comments: a bundle gives its courses, a later module opens on its date, students ask and the team replies", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Bundle");

  // Starter: Module 1 now, Module 2 a week after joining.
  const starter = await newCourse(page, subAccountId, "Starter", "Intro");
  await page.getByRole("button", { name: "Add module" }).click();
  await expect(page.getByRole("textbox", { name: "Module name" })).toHaveCount(2);
  await addLesson(page, "Week two", 1);
  const drip = page.getByLabel("Unlock after days").nth(1);
  await drip.fill("7");
  await drip.blur();
  await expect.poll(async () => (await db<{ d: number }[]>`select drip_days as d from course_modules where course_id = ${starter} order by position`).map((m) => m.d)).toEqual([0, 7]);
  // Comments on for Starter.
  await page.goto(`/s/${subAccountId}/courses/${starter}?tab=settings`);
  await page.getByLabel(/Students can comment under lessons/).check();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();

  const advanced = await newCourse(page, subAccountId, "Advanced", "Deep dive");
  await publish(page, subAccountId, advanced);

  // The bundle ticks both; they can't be bundles themselves then.
  const bundle = await newCourse(page, subAccountId, "All access", "How to use the bundle");
  await page.goto(`/s/${subAccountId}/courses/${bundle}?tab=settings`);
  await page.getByLabel("Starter").check();
  await page.getByLabel("Advanced").check();
  await page.getByRole("button", { name: "Save bundle" }).click();
  await expect(page.getByText(/Bundle · 2 courses/)).toBeVisible();
  await publish(page, subAccountId, bundle);
  await page.goto(`/s/${subAccountId}/courses/${starter}?tab=settings`);
  await expect(page.getByText(/This course is in a bundle, so it can't be a bundle itself/)).toBeVisible();

  // A student gets the bundle: both courses come with it.
  const email = `${unique("learner")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/courses/${bundle}?tab=students`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Divya Menon");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const student = await (await browser.newContext()).newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${bundle}`);
  await expect(student.getByRole("heading", { name: "Included in this bundle" })).toBeVisible();
  await expect(student.locator("#portal-main").getByRole("link", { name: /Starter/ })).toBeVisible();
  await expect(student.locator("#portal-main").getByRole("link", { name: /Advanced/ })).toBeVisible();

  // Starter: Module 2 is locked until a week after joining (the date in India).
  await student.locator("#portal-main").getByRole("link", { name: /Starter/ }).click();
  await expect(student).toHaveURL(new RegExp(`/c/${starter}`));
  const opens = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" }).format(new Date(Date.now() + 7 * 86_400_000));
  await expect(student.getByText(`Opens on ${opens}`)).toBeVisible();
  await expect(student.getByRole("link", { name: "Week two" })).toHaveCount(0);

  // A question under the lesson; the team replies from the Comments tab.
  await expect(student.getByRole("heading", { name: "Intro" })).toBeVisible();
  await student.getByPlaceholder("Ask a question or share what you learned…").fill("Do I need a mat for this?");
  await student.getByRole("button", { name: "Post", exact: true }).click();
  await expect(student.getByText("Do I need a mat for this?")).toBeVisible();

  await page.goto(`/s/${subAccountId}/courses/${starter}?tab=comments`);
  await expect(page.getByRole("link", { name: "Comments (1)" })).toBeVisible();
  await expect(page.getByText("Do I need a mat for this?")).toBeVisible();
  await page.getByLabel("Reply to Divya Menon").fill("Any soft surface works.");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.getByText("Any soft surface works.")).toBeVisible();

  // Each comment's buttons say whose comment they act on.
  await expect(page.getByRole("button", { name: "Remove comment by Divya Menon" })).toBeVisible();
  await student.reload();
  await expect(student.getByText("Any soft surface works.")).toBeVisible();
  await expect(student.getByRole("button", { name: "Reply to Divya M", exact: true })).toBeVisible();

  // Taking the bundle away takes its courses too.
  await page.goto(`/s/${subAccountId}/courses/${bundle}?tab=students`);
  await page.getByRole("button", { name: "Remove access for Divya Menon" }).click();
  await expect(page.getByRole("button", { name: "Restore access for Divya Menon" })).toBeVisible();
  await student.goto(`/learn/${subAccountId}/c/${starter}`);
  await expect(student.getByText("Please purchase to access this course and group.")).toBeVisible();
});
