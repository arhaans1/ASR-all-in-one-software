import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, chooseTrigger } from "./helpers";

async function newFolder(page: Page, name: string) {
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Folder name").fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
}

async function newWorkflow(page: Page, name: string, folderPath?: string) {
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const dialog = page.getByRole("dialog");
  if (folderPath) await expect(dialog.getByText(`It goes in ${folderPath}.`)).toBeVisible();
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  return page.url().split("/").pop()!;
}

const pathNav = (page: Page) => page.getByRole("navigation", { name: "Folder path" });

test("Automations: nested folders (GHL style) and the Delete contact step must come last", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Folders");
  const list = `/s/${subAccountId}/automations`;

  // A folder, a subfolder inside it, and a workflow created inside the open folder.
  await page.goto(list);
  await newFolder(page, "Webinar");
  await page.getByRole("link", { name: "Webinar", exact: true }).click();
  await expect(page).toHaveURL(/folder=[0-9a-f-]{36}/);
  await expect(pathNav(page).getByRole("link")).toHaveText(["All workflows"]);
  await expect(pathNav(page).locator("[aria-current=page]")).toHaveText("Webinar");
  await expect(page.getByText("This folder is empty.")).toBeVisible();
  await newFolder(page, "Reminders");
  const webinar = await newWorkflow(page, "Webinar reminders", "Webinar");

  // The Delete contact step: warned about, refused unless it's last.
  await chooseTrigger(page, "Tag added");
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

  // A workflow at the top; the folder row counts what's inside it, subfolders included.
  await page.goto(list);
  await newWorkflow(page, "Spam clean-up");
  // Back from the editor without a reload: the new workflow is on the list (the browser keeps pages for 30 seconds).
  await page.getByRole("link", { name: "Automations", exact: true }).first().click();
  await expect(page).toHaveURL(/\/automations$/);
  await expect(page.getByRole("link", { name: "Spam clean-up", exact: true })).toBeVisible();
  await expect(page.locator("[data-folder-row=Webinar]")).toContainText("1 workflow · 1 folder");
  await expect(page.getByRole("link", { name: "Webinar reminders" })).toHaveCount(0);

  // Move to a subfolder with "Move".
  await page.getByRole("button", { name: "Actions for Spam clean-up" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByRole("dialog").getByLabel("Folder").selectOption({ label: "Webinar / Reminders" });
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved “Spam clean-up” to Reminders.")).toBeVisible();
  await expect(page.locator("[data-folder-row=Webinar]")).toContainText("2 workflows · 1 folder");
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toHaveCount(0);

  // Into Webinar > Reminders, then drag the workflow onto "Webinar" in the path.
  await page.getByRole("link", { name: "Webinar", exact: true }).click();
  await page.getByRole("link", { name: "Reminders", exact: true }).click();
  await expect(pathNav(page).getByRole("link")).toHaveText(["All workflows", "Webinar"]);
  await expect(pathNav(page).locator("[aria-current=page]")).toHaveText("Reminders");
  await page.getByRole("row", { name: /Spam clean-up/ }).dragTo(pathNav(page).getByRole("link", { name: "Webinar" }));
  await expect(page.getByText("Moved “Spam clean-up” to Webinar.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toHaveCount(0);

  // Rename the subfolder; then delete the parent: nothing inside is lost.
  await pathNav(page).getByRole("link", { name: "Webinar" }).click();
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for folder Reminders" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Day before");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: "Day before", exact: true })).toBeVisible();
  await pathNav(page).getByRole("link", { name: "All workflows" }).click();
  await page.getByRole("button", { name: "Actions for folder Webinar" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(page.getByRole("dialog")).toContainText("No workflows are deleted. Its 2 workflows and 1 folder move up to All workflows.");
  await page.getByRole("dialog").getByRole("button", { name: "Delete folder" }).click();
  await expect(page.getByText("Folder deleted. 2 workflows moved up.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Day before", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Webinar reminders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toBeVisible();

  // Tick several (or "select all") and move them together, like GHL's bulk Move to Folder.
  const bulk = page.getByRole("region", { name: "Selected workflows" });
  await page.getByRole("checkbox", { name: "Select Webinar reminders" }).check();
  await expect(bulk).toContainText("1 workflow selected");
  await page.getByRole("checkbox", { name: "Select all workflows here" }).check();
  await expect(bulk).toContainText("2 workflows selected");
  await bulk.getByRole("button", { name: "Move to…" }).click();
  await page.getByRole("dialog").getByLabel("Folder").selectOption({ label: "Day before" });
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved 2 workflows to Day before.")).toBeVisible();
  await expect(bulk).toHaveCount(0);
  await expect(page.locator("[data-folder-row='Day before']")).toContainText("2 workflows");
  await expect(page.getByRole("link", { name: "Webinar reminders" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Spam clean-up" })).toHaveCount(0);

  // Search finds workflows in any folder and says where each is.
  await page.getByRole("searchbox", { name: "Search all workflows" }).fill("webinar");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("row", { name: /Webinar reminders/ })).toContainText("Day before");

  const rows = await db<{ name: string; folder: string | null }[]>`select name, folder from workflows where sub_account_id = ${subAccountId} order by name`;
  expect(rows).toEqual([
    { name: "Spam clean-up", folder: "Day before" },
    { name: "Webinar reminders", folder: "Day before" },
  ]);
  expect(webinar).toMatch(/[0-9a-f-]{36}/);
});
