import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Folders": file automations in folders, filter by status, search, rename a folder.
test("automations: folders, status filter, search and folder rename", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Folders");
  await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps, folder) values
    (${agencyId}, ${subAccountId}, 'Webinar reminders', 'active', ${db.json({ type: "form_submitted", formId: null })}, ${db.json([])}, 'Webinar'),
    (${agencyId}, ${subAccountId}, 'Lead nurture', 'draft', ${db.json({ type: "form_submitted", formId: null })}, ${db.json([])}, null),
    (${agencyId}, ${subAccountId}, 'No-show follow-up', 'paused', ${db.json({ type: "form_submitted", formId: null })}, ${db.json([])}, null)`;

  await page.goto(`/s/${subAccountId}/automations`);
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(3);

  // Move "Lead nurture" into the Webinar folder.
  await page.getByRole("button", { name: "Move Lead nurture to a folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder").fill("Webinar");
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  const folders = page.locator("[data-workflow-folders]");
  await expect(folders.getByRole("link", { name: /Webinar\s*2/ })).toBeVisible();

  await folders.getByRole("link", { name: /Webinar\s*2/ }).click();
  await expect(rows).toHaveCount(2);
  // Status filter inside the folder.
  await page.locator("[data-workflow-status]").getByRole("link", { name: "Draft" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Lead nurture");
  await page.locator("[data-workflow-status]").getByRole("link", { name: "Any status" }).click();

  // Rename the folder: both automations follow.
  await page.getByRole("button", { name: "Rename folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/folder=Masterclass/);
  await expect(rows).toHaveCount(2);
  const stored = await db`select name, folder from workflows where sub_account_id = ${subAccountId} order by name`;
  expect(stored.map((r) => [r.name, r.folder])).toEqual([
    ["Lead nurture", "Masterclass"],
    ["No-show follow-up", null],
    ["Webinar reminders", "Masterclass"],
  ]);

  // Search across all folders.
  await folders.getByRole("link", { name: /^All/ }).click();
  await page.waitForURL((u) => !u.searchParams.has("folder"));
  await expect(rows).toHaveCount(3);
  await page.getByLabel("Search automations").fill("no-show");
  await page.getByLabel("Search automations").press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("No-show follow-up");
});
