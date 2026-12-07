import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function newWorkflow(page: Page, subAccountId: string, name: string, folder: string) {
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Folder").fill(folder);
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  return page.url().split("/").pop()!;
}

test("Automations: folders (create in one, move, filter) and the Delete contact step must come last", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Folders");
  const webinar = await newWorkflow(page, subAccountId, "Webinar reminders", "Webinar");
  await newWorkflow(page, subAccountId, "Spam clean-up", "");

  // The Delete contact step: warned about, refused unless it's last.
  await page.getByLabel("Trigger").selectOption({ label: "Tag added" });
  await page.locator("#trig-tag").fill("spam");
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete contact", exact: true }).click();
  await expect(page.getByText("Deletes the contact for good, with their deals, notes, tasks and conversations")).toBeVisible();
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
  await page.getByLabel("Tag", { exact: true }).last().fill("after");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("“Delete contact” must be the last step")).toBeVisible();
  await page.getByRole("button", { name: "Move step 2 up" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();

  // Folders on the list.
  await page.goto(`/s/${subAccountId}/automations`);
  const folders = page.getByRole("navigation", { name: "Folders" });
  await expect(folders.getByRole("link")).toHaveText(["All 2", "Webinar 1", "No folder 1"]);
  await page.getByRole("button", { name: "Move Spam clean-up to a folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder").fill("Housekeeping");
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(folders.getByRole("link")).toHaveText(["All 2", "Housekeeping 1", "Webinar 1"]);

  await folders.getByRole("link", { name: /Webinar/ }).click();
  await expect(page).toHaveURL(/folder=Webinar/);
  await expect(page.getByRole("link", { name: "Webinar reminders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toHaveCount(0);

  // A new workflow from inside a folder starts in it.
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await expect(page.getByRole("dialog").getByLabel("Folder")).toHaveValue("Webinar");
  await page.keyboard.press("Escape");

  const rows = await db<{ name: string; folder: string | null }[]>`select name, folder from workflows where sub_account_id = ${subAccountId} order by name`;
  expect(rows).toEqual([
    { name: "Spam clean-up", folder: "Housekeeping" },
    { name: "Webinar reminders", folder: "Webinar" },
  ]);
  expect(webinar).toMatch(/[0-9a-f-]{36}/);
});
