import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("automations: a double-clicked Create makes one workflow; a Meta event step with no dataset warns on its card and on save", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Autos");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Lead follow-up");
  await dialog.getByRole("button", { name: "Create" }).dblclick();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await page.waitForTimeout(1500); // a second create would have landed by now
  expect((await db`select count(*)::int n from workflows where sub_account_id = ${subAccountId}`)[0]!.n).toBe(1);

  // A "Send Meta event" step with no dataset (and no funnel): its card says so, and saving says it can't be turned on yet.
  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Send Meta event" }).click();
  await expect(page.getByText("Needs a Meta dataset: choose one in this step.")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Workflow saved, but it can't be turned on yet\. Choose a Meta dataset/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
});
