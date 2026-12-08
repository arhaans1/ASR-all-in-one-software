import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Allow re-entry": on by default; turned off in the builder, saved and read back.
test("Automation builder: turning off “Contacts can go through it more than once” is saved and reads back", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Reentry");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Welcome once");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;
  const stored = async () => (await db<{ allow_reentry: boolean }[]>`select allow_reentry from workflows where id = ${workflowId}`)[0]!.allow_reentry;

  const box = page.getByRole("checkbox", { name: /Contacts can go through it more than once/ });
  await expect(box).toBeChecked();
  expect(await stored()).toBe(true);
  await box.uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await expect.poll(stored).toBe(false);

  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Contacts can go through it more than once/ })).not.toBeChecked();
});
