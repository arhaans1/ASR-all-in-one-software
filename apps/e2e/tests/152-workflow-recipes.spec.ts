import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Recipes": a new workflow can start from a ready-made recipe, filled in as a draft.
test("automation recipes: a new workflow starts from a recipe, as an editable draft", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Recipes");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Cart reminders");
  await dialog.locator("[data-workflow-recipes] summary").click();
  await expect(dialog.getByText(/two reminders, stopping once they pay/)).toBeVisible();
  await dialog.getByLabel("Start from").selectOption({ label: "Recipe: Abandoned checkout" });
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);

  await expect(page.getByLabel("Trigger", { exact: true })).toHaveAttribute("data-trigger", "checkout_abandoned");
  await expect(page.getByText("You left something behind, {{contact.first_name | there}}").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();
  const [w] = await db<{ status: string; steps: { type: string }[]; exit_on: { type: string }[] }[]>`
    select status, steps, exit_on from workflows where sub_account_id = ${subAccountId} and name = 'Cart reminders'`;
  expect(w!.status).toBe("draft");
  expect(w!.steps.map((s) => s.type)).toEqual(["send_email", "wait", "send_email"]);
  expect(w!.exit_on).toEqual([{ type: "order_paid" }]);

  // "A blank workflow" is still the default.
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await expect(page.getByRole("dialog").getByLabel("Start from")).toHaveValue("");
});
