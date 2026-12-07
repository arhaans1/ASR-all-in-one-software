import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * Automations → "Build with AI" (docs/AUTOMATIONS-MCP.md "Build with AI"). No AI provider is reached in tests: without the
 * account's AI key it says how to add one, keeps the description, and saves nothing.
 */
test("automations: Build with AI asks for a description, then for the account's AI key", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "WfAi");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "Build with AI" }).click();
  const dialog = page.getByRole("dialog", { name: "Build with AI" });
  const build = dialog.getByRole("button", { name: "Build draft" });
  await expect(build).toBeDisabled();
  await dialog.getByRole("button", { name: /^When a deal is won/ }).click();
  await expect(dialog.getByLabel("What should it do?")).toHaveValue(/thank the customer by email/);
  await build.click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(dialog.getByLabel("What should it do?")).toHaveValue(/thank the customer by email/);
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/automations$`));
});
