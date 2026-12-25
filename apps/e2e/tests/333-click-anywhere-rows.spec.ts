import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

/** A real mouse click at a point of the box, whatever is drawn there. */
async function clickAt(page: Page, box: Locator, at: { right?: number; bottom?: number }) {
  await box.scrollIntoViewIfNeeded();
  const b = (await box.boundingBox())!;
  await page.mouse.click(at.right === undefined ? b.x + b.width / 2 : b.x + b.width - at.right, at.bottom === undefined ? b.y + b.height / 2 : b.y + b.height - at.bottom);
}

test("lessons open from anywhere on their row, in the course editor and in the member portal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Rows");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Ads Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const sheet = page.getByRole("dialog");
  for (const title of ["Start here", "Your offer"]) {
    await page.getByRole("button", { name: "Add lesson" }).first().click();
    await sheet.getByLabel("Title").fill(title);
    await sheet.getByRole("button", { name: "Save lesson" }).click();
    await expect(sheet).toBeHidden();
  }

  // The editor: the lesson's icon and the row's edge open it; Duplicate and the drag handle don't.
  const row = page.locator('[data-lesson="Your offer"]');
  await row.getByRole("img").click();
  await expect(sheet.getByLabel("Title")).toHaveValue("Your offer");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await clickAt(page, row, { right: 4 });
  await expect(sheet.getByLabel("Title")).toHaveValue("Your offer");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await row.getByRole("button", { name: "Drag Your offer" }).click();
  await row.getByRole("button", { name: "Duplicate Your offer" }).click();
  await expect(page.locator("[data-lesson]")).toHaveCount(3);
  await expect(sheet).toBeHidden();

  await db`update course_lessons set thumbnail_url = 'https://cdn.example.com/t.png' where title = 'Your offer' and module_id in (select id from course_modules where course_id = ${courseId})`;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("rows")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/learning/courses/${courseId}?tab=students`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The portal: the thumbnail, the circle and the empty space beside the title all open the lesson.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const lessons = student.getByRole("navigation", { name: "Course outline" }).locator("li");
  const heading = (name: string) => student.getByRole("heading", { level: 1, name });
  await expect(heading("Start here")).toBeVisible();
  await lessons.nth(1).locator("[data-lesson-thumb]").click();
  await expect(heading("Your offer")).toBeVisible();
  await clickAt(student, lessons.nth(0), { right: 6 });
  await expect(heading("Start here")).toBeVisible();
  await lessons.nth(1).locator("svg").first().click();
  await expect(heading("Your offer")).toBeVisible();

  // Completing is its own button: the lesson stays open and only its circle fills in.
  const url = student.url();
  await student.getByRole("button", { name: "Mark as complete" }).click();
  await expect(student.getByRole("button", { name: "Completed" })).toBeVisible();
  await expect(heading("Your offer")).toBeVisible();
  expect(student.url()).toBe(url);
  await student.close();
});

test("a funnel step is selected from anywhere on its card; its icons keep their own clicks", async ({ page, context }) => {
  const { subAccountId } = await newWorkspace(page, "Steps");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /^Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const funnelUrl = page.url();

  const steps = page.locator("ol[data-steps] > li");
  const [first, second] = (await steps.locator("[data-step-name]").allTextContents()) as [string, string];
  const panel = (name: string) => page.locator(`[data-step-panel="${name}"]`);
  await expect(panel(first)).toBeVisible();
  // The address, the numbers, the step's number and the empty edge of the card.
  await steps.nth(1).locator(".font-mono").click();
  await expect(panel(second)).toBeVisible();
  await steps.nth(0).locator("[data-step-metric]").click();
  await expect(panel(first)).toBeVisible();
  await steps.nth(1).getByText("2", { exact: true }).click();
  await expect(panel(second)).toBeVisible();
  await clickAt(page, steps.nth(0), { right: 4, bottom: 10 });
  await expect(panel(first)).toBeVisible();

  // The gear, the menu, the preview and the drag handle of the other step don't select it.
  await steps.nth(1).getByRole("button", { name: `Quick settings for "${second}"` }).click();
  await expect(page.getByRole("dialog", { name: `Quick settings: ${second}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await steps.nth(1).getByRole("button", { name: `More actions for "${second}"` }).click();
  await expect(page.getByRole("menuitem", { name: "Move up" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Move up" })).toBeHidden();
  const [preview] = await Promise.all([context.waitForEvent("page"), steps.nth(1).getByRole("link", { name: /^Preview/ }).click()]);
  await preview.close();
  await steps.nth(1).hover();
  await steps.nth(1).getByTitle("Drag to reorder").click();
  await expect(panel(first)).toBeVisible();

  // The funnels list: another cell opens the funnel, Ctrl + click opens it in a new tab, ticking it doesn't open it.
  await page.goto(`/s/${subAccountId}/funnels`);
  const list = page.getByRole("button", { name: "List view" });
  const row = page.locator('[data-funnel-row="Free guide"]');
  await list.click();
  await row.getByRole("checkbox").check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await row.getByRole("button").last().click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(page).toHaveURL(/\/funnels$/);
  const [tab] = await Promise.all([context.waitForEvent("page"), row.locator("td").nth(2).click({ modifiers: ["ControlOrMeta"] })]);
  await tab.waitForURL(funnelUrl.split("?")[0] + "**");
  await tab.close();
  await expect(page).toHaveURL(/\/funnels$/);
  await row.locator("td").nth(3).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);

  // The same funnel as a card: its stats line opens it.
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Grid view" }).click();
  await clickAt(page, page.locator('[data-funnel-card="Free guide"]'), { bottom: 8 });
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
});
