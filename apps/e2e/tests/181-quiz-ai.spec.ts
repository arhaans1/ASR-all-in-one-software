import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// docs/COURSES.md "Quizzes": "Write questions with AI" in a lesson's quiz asks for the AI key first and leaves the quiz as it was.
test("courses: Write questions with AI asks for the AI key and keeps the quiz", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "QuizAi");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Money basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("What is a SIP?");
  await sheet.getByLabel("Lesson notes").fill("A SIP invests a fixed amount every month.");
  await sheet.getByRole("button", { name: "Write questions with AI" }).click();
  await expect(page.getByText("Add your AI key first")).toBeVisible();
  // No quiz was added; the manual way still works.
  await expect(sheet.getByLabel("Question 1")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Add a quiz" }).click();
  await expect(sheet.getByLabel("Question 1")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Write questions with AI" })).toBeVisible();
});
