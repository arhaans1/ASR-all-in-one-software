import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Module images and "Use the video's thumbnail" (docs/COURSES.md "Module images" and "Lesson thumbnails"): the team gives a module a header image
// and takes a lesson's thumbnail from its YouTube video; members see both in the portal.

test("a module's image and a lesson's video thumbnail show in the member portal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "ModuleImages");
  const email = `${unique("ravi")}@gmail.com`;

  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Steady Hands");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // The module's image: a link here (uploads are covered for banners in 222).
  await page.getByRole("button", { name: /^Image for / }).first().click();
  const imageDialog = page.getByRole("dialog");
  await imageDialog.getByLabel("Image link").fill("https://cdn.example.com/module-one.png");
  await expect(imageDialog.getByRole("img", { name: "Module image preview" })).toBeVisible();
  await imageDialog.getByRole("button", { name: "Save image" }).click();
  await expect(page.getByText("Module image saved.")).toBeVisible();
  await expect(imageDialog).toBeHidden();
  await expect(page.locator("[data-module-thumb]").first()).toBeAttached();
  const [mod] = await db`select thumbnail_url from course_modules where course_id = ${courseId}`;
  expect(mod!.thumbnail_url).toBe("https://cdn.example.com/module-one.png");

  // A YouTube lesson: "Use the video's thumbnail" fills the thumbnail with YouTube's own image.
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Warm up");
  await sheet.getByLabel(/^Video link/).fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await sheet.getByRole("button", { name: "Use the video's thumbnail" }).click();
  await expect(sheet.getByRole("textbox", { name: /^Thumbnail/ })).toHaveValue("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  const [lesson] = await db`select thumbnail_url from course_lessons where course_id = ${courseId}`;
  expect(lesson!.thumbnail_url).toBe("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Ravi Kumar");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const header = student.locator("[data-module-header]").first();
  await expect(header).toBeAttached();
  expect(await header.getAttribute("style")).toContain("https://cdn.example.com/module-one.png");
  const thumb = student.locator("[data-lesson-thumb]").first();
  expect(await thumb.getAttribute("style")).toContain("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");

  // Continue learning on the portal home shows the next lesson with its thumbnail.
  await student.goto(`/learn/${subAccountId}`);
  await expect(student.getByText("Next: Warm up")).toBeVisible();
  expect(await student.locator("[data-continue-thumb]").first().getAttribute("style")).toContain("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");

  // Removing the image takes the header away.
  await page.goto(`/s/${subAccountId}/courses/${courseId}`);
  await page.getByRole("button", { name: /^Image for / }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove image" }).click();
  await expect(page.getByText("Module image removed.")).toBeVisible();
  await expect(page.locator("[data-module-thumb]")).toHaveCount(0);
  const [cleared] = await db`select thumbnail_url from course_modules where course_id = ${courseId}`;
  expect(cleared!.thumbnail_url).toBeNull();
});
