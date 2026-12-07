import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * Contacts → Filters → "Find with AI" (docs/CONTACTS.md "Find with AI"). No AI provider is reached in tests: without
 * the account's AI key it says how to add one, and the filters below are left as they were.
 */
test("contacts: Find with AI asks for the account's AI key and leaves the filters alone", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "FindAi");
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /^Filters/ }).click();
  const dialog = page.getByRole("dialog", { name: "Filter contacts" });
  const ai = dialog.getByTestId("find-with-ai");
  await expect(ai.getByRole("button", { name: "Find with AI" })).toBeDisabled();
  await ai.getByLabel("Find with AI").fill("VIP leads from the last 30 days");
  await ai.getByLabel("Find with AI").press("Enter"); // Enter asks the AI; it doesn't apply the filters
  await expect(ai.getByRole("alert")).toContainText("Add your AI key first");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/contacts$`));
});
