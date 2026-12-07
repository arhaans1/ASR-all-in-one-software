import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// The test browser can't fetch the video, so we tell the player it played to the end, as the browser would.
const endVideo = (page: Page) => page.locator("video").first().evaluate((v) => v.dispatchEvent(new Event("ended")));

async function videoSetting(page: Page, subAccountId: string, courseId: string, label: string) {
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=settings`);
  await page.getByLabel("Lessons with a video").selectOption({ label });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByLabel("Lessons with a video").locator("option:checked")).toHaveText(label, { timeout: 1000 });
  }).toPass();
}

// docs/COURSES.md "Completing with the video".
test("complete with the video: watch to the end before marking complete, or complete when the video ends", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "VideoDone");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga at home");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  for (const title of ["Breathing", "Sun salutation"]) {
    await page.getByRole("button", { name: "Add lesson" }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Title").fill(title);
    await sheet.getByLabel("Video link").fill(`https://videos.example.com/${title.toLowerCase().replace(" ", "-")}.mp4`);
    await sheet.getByRole("button", { name: "Save lesson" }).click();
    await expect(sheet).toBeHidden();
  }

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await expect(page.getByLabel("Lessons with a video")).toHaveValue("manual");
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByLabel("Lessons with a video").selectOption({ label: "Watch to the end, then mark complete" });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // Required: no Mark as complete until the video has played to the end.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByRole("heading", { level: 1, name: "Breathing" })).toBeVisible();
  await expect(student.getByText("Watch the video to the end to complete this lesson.")).toBeVisible();
  await expect(student.getByRole("button", { name: "Mark as complete" })).toHaveCount(0);
  await endVideo(student);
  await student.getByRole("button", { name: "Mark as complete" }).click();
  // Completing moves on to the next lesson, which again waits for its video.
  await expect(student.getByRole("heading", { level: 1, name: "Sun salutation" })).toBeVisible();
  await expect(student.getByText("1/2 done")).toBeVisible();
  await expect(student.getByText("Watch the video to the end to complete this lesson.")).toBeVisible();

  // Auto: the lesson completes itself when the video ends.
  await videoSetting(page, subAccountId, courseId, "Complete when the video ends");
  await student.reload();
  await expect(student.getByRole("heading", { level: 1, name: "Sun salutation" })).toBeVisible();
  await expect(student.getByRole("button", { name: "Mark as complete" })).toBeVisible();
  await endVideo(student);
  await expect(student.getByRole("button", { name: "Completed" })).toBeVisible();
  await expect(student.getByText("2/2 done")).toBeVisible();

  // docs/COURSES.md "Picking up where they left off": the player reports she's 2:05 into the 10-minute video; next time
  // it picks up there.
  await expect(student.locator("[data-resume-at]")).toHaveCount(0);
  await student.locator("video").first().evaluate((v) => {
    Object.defineProperty(v, "currentTime", { get: () => 125, configurable: true });
    Object.defineProperty(v, "duration", { get: () => 600, configurable: true });
    v.dispatchEvent(new Event("timeupdate"));
  });
  await expect
    .poll(async () => (await db<{ p: number }[]>`select v.position_seconds as p from lesson_video_positions v join course_lessons l on l.id = v.lesson_id where l.course_id = ${courseId}`)[0]?.p)
    .toBe(125);
  await student.reload();
  await expect(student.getByText("Picks up at 2:05, where you left off.")).toBeVisible();
});
