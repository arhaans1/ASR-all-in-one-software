import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// WhatsApp templates page: folders (only in the app, nothing at Meta), multi-select move, search and filters.
test("WhatsApp templates: folders, move several (approved too), search and filter by status and category", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "TplFolders");
  const base = `/s/${subAccountId}/conversations/templates`;
  const add = (name: string, category: string, status: string) =>
    db`insert into whatsapp_templates (agency_id, sub_account_id, name, category, status, body, meta_id)
       values (${agencyId}, ${subAccountId}, ${name}, ${category}, ${status}, ${`Hello from ${name}`}, ${status === "draft" ? null : `m-${name}`})`;
  await add("diwali_offer", "MARKETING", "approved");
  await add("visit_reminder", "UTILITY", "draft");
  await add("login_code", "AUTHENTICATION", "rejected");

  await page.goto(base);
  for (const name of ["diwali_offer", "visit_reminder", "login_code"]) await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

  // A folder, then two templates moved into it at once (one already approved by Meta).
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Offers");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page.locator("[data-folder-row=Offers]")).toBeVisible();
  await page.getByRole("checkbox", { name: "Select diwali_offer" }).check();
  await page.getByRole("checkbox", { name: "Select visit_reminder" }).check();
  await expect(page.getByRole("region", { name: "Selected templates" })).toContainText("2 templates selected");
  await page.getByRole("button", { name: "Move to…" }).click();
  await page.getByRole("dialog").getByLabel("Folder").selectOption({ label: "Offers" });
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved 2 templates to Offers.")).toBeVisible();
  await expect(page.locator("[data-folder-row=Offers]")).toContainText("2 templates");
  await expect(page.getByRole("link", { name: "diwali_offer", exact: true })).toHaveCount(0);
  const [moved] = await db<{ status: string; meta_id: string }[]>`select status, meta_id from whatsapp_templates where sub_account_id = ${subAccountId} and name = 'diwali_offer'`;
  expect(moved).toEqual({ status: "approved", meta_id: "m-diwali_offer" });

  // Inside the folder; New template there goes into it.
  await page.getByRole("link", { name: "Offers", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Folder path" }).getByRole("link")).toHaveText(["All templates"]);
  await expect(page.getByRole("link", { name: "diwali_offer", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "New template" })).toHaveAttribute("href", /\/new\?folder=[0-9a-f-]{36}$/);

  // Filters look in every folder and show each match's folder.
  await page.goto(base);
  await page.getByLabel("Filter by status").selectOption("approved");
  await expect(page).toHaveURL(/status=approved/);
  await expect(page.getByRole("link", { name: "diwali_offer", exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /diwali_offer/ })).toContainText("Offers");
  await expect(page.getByRole("link", { name: "login_code", exact: true })).toHaveCount(0);
  await page.getByLabel("Filter by status").selectOption("");
  await page.getByLabel("Filter by category").selectOption("UTILITY");
  await expect(page).toHaveURL(/category=UTILITY/);
  await expect(page.getByRole("link", { name: "visit_reminder", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "diwali_offer", exact: true })).toHaveCount(0);
  await page.goto(`${base}?q=login`);
  await expect(page.getByRole("link", { name: "login_code", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "visit_reminder", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("[data-folder-row=Offers]")).toBeVisible();

  // Deleting the folder keeps its templates: they move back to the top level.
  await page.getByRole("button", { name: "Actions for folder Offers" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(page.getByRole("dialog")).toContainText("No templates are deleted, and nothing changes at Meta.");
  await page.getByRole("dialog").getByRole("button", { name: "Delete folder" }).click();
  await expect(page.getByText("Folder deleted. 2 templates moved up.")).toBeVisible();
  await expect(page.getByRole("link", { name: "diwali_offer", exact: true })).toBeVisible();
  const rows = await db<{ folder_id: string | null }[]>`select folder_id from whatsapp_templates where sub_account_id = ${subAccountId}`;
  expect(rows.every((r) => r.folder_id === null)).toBe(true);
});
