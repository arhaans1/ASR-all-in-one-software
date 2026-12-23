import { expect, test, type Page } from "@playwright/test";
import { createClientAccount, db, newWorkspace, pickCustomDates, pickDates } from "./helpers";

const tile = (page: Page, label: string) =>
  page.locator("div.rounded-xl").filter({ has: page.locator("p", { hasText: new RegExp(`^${label}$`) }) }).locator("p").nth(1);

async function addContact(page: Page, subAccountId: string, first: string) {
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill(first);
  await dialog.getByLabel("Last name").fill("Rao");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
}

test("agency reports: every client account side by side, sortable, by date range; deleted accounts drop out of reports and SaaS income", async ({ page }) => {
  const { agencyId, subAccountId: clinic } = await newWorkspace(page, "Reports");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account
  const gym = await createClientAccount(page, agencyId, "Reports Gym");
  await addContact(page, clinic, "Meera");
  await addContact(page, clinic, "Arjun");
  await addContact(page, gym, "Kavya");

  // Both accounts, with this period's new leads; the total adds them up.
  await page.goto(`/agency/${agencyId}/reports`);
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Date range: Last 30 days" })).toBeVisible();
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  // Printed (or saved as PDF), the table stays and the agency menu doesn't.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("aside[data-safe-area=side]")).toBeHidden();
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
  await expect(rows).toHaveCount(2);
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
  await expect(tile(page, "New leads")).toHaveText("3");
  const clinicRow = page.getByRole("row", { name: /Reports Clinic/ });
  await expect(clinicRow.locator("td").nth(1)).toHaveText("2");
  await expect(page.getByRole("row", { name: /Reports Gym/ }).locator("td").nth(1)).toHaveText("1");
  await expect(clinicRow.getByRole("link", { name: "Reports Clinic" })).toHaveAttribute("href", `/s/${clinic}/reporting`);

  // Sort by new leads: the clinic (2) comes first, and the range stays.
  await page.getByRole("link", { name: "New leads" }).click();
  await expect(page).toHaveURL(/sort=newContacts/);
  await expect(page.getByRole("link", { name: "New leads ↓" })).toBeVisible();
  await expect(rows.first()).toContainText("Reports Clinic");
  await pickDates(page, "7d");
  await expect(page).toHaveURL(/sort=newContacts&range=7d/);
  await expect(page.getByRole("button", { name: "Date range: Last 7 days" })).toBeVisible();
  await expect(rows.first()).toContainText("Reports Clinic");

  // A custom range before these leads existed: nothing counted.
  await pickCustomDates(page, "2025-01-01", "2025-01-31");
  await expect(page).toHaveURL(/from=2025-01-01&to=2025-01-31/);
  await expect(tile(page, "New leads")).toHaveText("0");
  await expect(rows).toHaveCount(2);

  // Old links (?days=90) still pick the range.
  await page.goto(`/agency/${agencyId}/reports?days=90`);
  await expect(page.getByRole("button", { name: "Date range: Last 90 days" })).toBeVisible();
  await expect(tile(page, "New leads")).toHaveText("3");

  // SaaS income counts both client accounts; the CSV downloads.
  await page.getByRole("link", { name: "Your SaaS income" }).click();
  await expect(page.getByRole("heading", { name: "Your SaaS income" })).toBeVisible();
  await expect(tile(page, "Client accounts")).toHaveText("2");
  await page.goto(`/agency/${agencyId}/usage`);
  await expect(page.getByRole("meter", { name: "Client accounts", exact: true })).toHaveAttribute("aria-valuenow", "2");
  const csv = await page.request.get(`/agency/${agencyId}/revenue/export?range=30d`);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(csv.headers()["content-disposition"]).toMatch(/saas-income-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv/);

  // Delete the gym: it leaves the reports and the client-account count.
  await page.goto(`/s/${gym}/profile`);
  await page.getByRole("button", { name: "Delete account" }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByLabel(/to confirm/).fill("Reports Gym");
  await confirm.getByRole("button", { name: "Delete account" }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}\\?deleted=1`));

  await page.goto(`/agency/${agencyId}/reports`);
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole("row", { name: /Reports Gym/ })).toHaveCount(0);
  await expect(tile(page, "New leads")).toHaveText("2");
  await page.goto(`/agency/${agencyId}/revenue`);
  await expect(tile(page, "Client accounts")).toHaveText("1");
  // Plan & usage counted it out already; it still does.
  await page.goto(`/agency/${agencyId}/usage`);
  await expect(page.getByRole("meter", { name: "Client accounts", exact: true })).toHaveAttribute("aria-valuenow", "1");
});
