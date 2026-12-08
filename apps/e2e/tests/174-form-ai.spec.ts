import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * Forms → "Build with AI" (docs/FORMS.md "Build with AI"). No AI provider is reached in tests: without the account's
 * AI key it says how to add one, keeps the description, and saves nothing.
 */
test("forms: Build with AI asks for a description, then for the account's AI key", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "FormAi");
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "Build with AI" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Build a form with AI" });
  const build = dialog.getByRole("button", { name: "Build form" });
  await expect(build).toBeDisabled();
  await dialog.getByRole("button", { name: /^A webinar registration/ }).click();
  await expect(dialog.getByLabel("What should the form ask?")).toHaveValue(/reminders on WhatsApp/);
  await build.click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(dialog.getByLabel("What should the form ask?")).toHaveValue(/reminders on WhatsApp/);
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/forms$`));
});
