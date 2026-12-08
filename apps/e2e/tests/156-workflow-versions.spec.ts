import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Version history": each save keeps the version it replaced; Restore puts it back.
test("automation version history: a save keeps the old version, which can be restored (and the restore undone)", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Versions");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByLabel("Name").fill("Cart reminders");
  await create.getByLabel("Start from").selectOption({ label: "Recipe: Abandoned checkout" });
  await create.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);

  // Creating from a recipe saved over the empty draft (one version); renaming keeps the recipe version too.
  await page.getByLabel("Workflow name").fill("Cart reminders (short)");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  await page.getByRole("button", { name: "History" }).click();
  const history = page.getByRole("dialog", { name: "Version history" });
  const versions = history.getByRole("list", { name: "Earlier versions" });
  await expect(versions.locator(":scope > li")).toHaveCount(2); // the recipe version, and the empty draft before it
  const recipeVersion = versions.locator(":scope > li").filter({ hasText: "Checkout abandoned" });
  await expect(recipeVersion.getByText("Cart reminders", { exact: true })).toBeVisible();
  await recipeVersion.getByText(/3 steps/).click();
  await expect(recipeVersion.getByText("Email: You left something behind, {{contact.first_name | there}}")).toBeVisible();
  await recipeVersion.getByRole("button", { name: /^Restore the version saved/ }).click();
  const confirm = page.getByRole("dialog", { name: "Restore this version?" });
  await confirm.getByRole("button", { name: "Restore version" }).click();
  await expect(page.getByText("Version restored.")).toBeVisible();
  await expect(page.getByLabel("Workflow name")).toHaveValue("Cart reminders");
  const [w] = await db<{ name: string }[]>`select name from workflows where sub_account_id = ${subAccountId}`;
  expect(w!.name).toBe("Cart reminders");

  // The renamed version is in the history now, so the restore can be undone.
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("dialog", { name: "Version history" }).getByText("Cart reminders (short)", { exact: true })).toBeVisible();
});
