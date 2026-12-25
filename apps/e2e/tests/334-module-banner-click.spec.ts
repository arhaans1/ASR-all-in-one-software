import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// A module's image in the course outline opens the module's next lesson (docs/COURSES.md "Module images").

async function addLesson(page: Page, module: number, title: string) {
  await page.getByRole("button", { name: "Add lesson" }).nth(module).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill(title);
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
}

async function addImage(page: Page, module: number) {
  await page.getByRole("button", { name: /^Image for / }).nth(module).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Image link").fill(`https://cdn.example.com/module-${module}.png`);
  await dialog.getByRole("button", { name: "Save image" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-module-thumb]")).toHaveCount(module + 1);
}

test("clicking a module's image opens its next lesson, on computers and phones; a locked module's image does nothing", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "ModuleBanner");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Calm Days");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Three modules with an image: two lessons, one lesson, and one that opens next year.
  const names = page.getByLabel("Module name");
  for (const [i, name] of ["Settle in", "Thrive Without Burnout", "Live week"].entries()) {
    if (i > 0) await page.getByRole("button", { name: "Add module" }).click();
    await expect(names).toHaveCount(i + 1);
    await names.nth(i).fill(name);
    await names.nth(i).blur();
    await expect.poll(async () => (await db`select 1 from course_modules where course_id = ${courseId} and title = ${name}`).length).toBe(1);
  }
  await addLesson(page, 0, "Welcome");
  await addLesson(page, 0, "Breathing");
  await addLesson(page, 1, "Daily rhythm");
  await addLesson(page, 2, "Live Q&A");
  for (const i of [0, 1, 2]) await addImage(page, i);
  await page.getByLabel("When Live week opens").selectOption("date");
  const date = page.getByLabel("Live week opens on");
  const opens = `${new Date().getFullYear() + 1}-01-15`;
  await date.fill(opens);
  await date.blur();
  await expect.poll(async () => (await db`select drip_on::text as d from course_modules where course_id = ${courseId} and title = 'Live week'`)[0]?.d).toBe(opens);

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const outline = student.getByRole("navigation", { name: "Course outline" });
  const title = (name: string) => student.getByRole("heading", { level: 1, name });
  const banner = (name: string) => outline.getByRole("link", { name: `Open ${name}` });
  await expect(title("Welcome")).toBeVisible();

  // A click opens the single lesson of its module.
  await expect(banner("Thrive Without Burnout")).toHaveCSS("cursor", "pointer");
  await banner("Thrive Without Burnout").click();
  await expect(title("Daily rhythm")).toBeVisible();

  // The keyboard: Space, then Enter. The first module goes on to the lesson not done yet.
  await banner("Settle in").press("Space");
  await expect(title("Welcome")).toBeVisible();
  await student.getByRole("button", { name: "Mark as complete" }).click();
  await expect(outline.getByRole("link", { name: "Open Settle in: Breathing" })).toBeVisible();
  await banner("Settle in").press("Enter");
  await expect(title("Breathing")).toBeVisible();

  // Every lesson done: back to the module's first one.
  await student.getByRole("button", { name: "Mark as complete" }).click();
  await expect(outline.getByRole("link", { name: "Open Settle in: Welcome" })).toBeVisible();
  await banner("Settle in").click();
  await expect(title("Welcome")).toBeVisible();

  // The module that hasn't opened: its image is there, but it's no link and a click stays on the lesson.
  await expect(outline.locator("[data-module-header]")).toHaveCount(3);
  await expect(banner("Live week")).toHaveCount(0);
  const url = student.url();
  await outline.locator("[data-module-header]").nth(2).click();
  await expect(title("Welcome")).toBeVisible();
  expect(student.url()).toBe(url);

  // Phones: the outline sits under the lesson; a tap opens the lesson and shows it from the top.
  await student.setViewportSize({ width: 390, height: 844 });
  await banner("Thrive Without Burnout").click();
  await expect(title("Daily rhythm")).toBeInViewport();
  // The image of the lesson already open brings it back into view too.
  await banner("Thrive Without Burnout").scrollIntoViewIfNeeded();
  await banner("Thrive Without Burnout").click();
  await expect(title("Daily rhythm")).toBeInViewport();
});
