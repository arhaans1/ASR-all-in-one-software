import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * Courses → "Build with AI" (docs/COURSES.md "Build with AI"). No AI provider is reached in tests: without the
 * account's AI key it says how to add one, keeps the description, and saves nothing.
 */
test("courses: Build with AI asks for a description, then for the account's AI key", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CourseAi");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "Build with AI" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Plan a course with AI" });
  const plan = dialog.getByRole("button", { name: "Plan course" });
  await expect(plan).toBeDisabled();
  await dialog.getByRole("button", { name: /^Spoken English/ }).click();
  await expect(dialog.getByLabel("What's the course about?")).toHaveValue(/mock interviews/);
  await plan.click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(dialog.getByLabel("What's the course about?")).toHaveValue(/mock interviews/);
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/learning/courses$`));
});
