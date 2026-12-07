import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("custom reports: build one with a live preview, save it, change it, download it and delete it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CustomReports");
  for (const [first, source] of [["Asha", "Instagram"], ["Ravi", "Instagram"], ["Meera", "Google"]] as const) {
    await db`insert into contacts (agency_id, sub_account_id, first_name, source) values (${agencyId}, ${subAccountId}, ${first}, ${source})`;
  }

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.locator("[data-report-links]").getByRole("link", { name: "Custom reports" }).click();
  await expect(page.getByText("No custom reports yet")).toBeVisible();
  await page.getByRole("link", { name: "New report" }).click();

  // The preview follows the fields: contacts by lead source.
  const preview = page.locator("[data-report-preview]");
  await page.getByLabel("Group by").selectOption("source");
  await expect(page).toHaveURL(/groupBy=source/);
  await expect(preview.getByText("Contacts by lead source, last 30 days")).toBeVisible();
  await expect(preview.locator("[data-report-bars]")).toContainText("Instagram");
  await expect(preview.locator("[data-report-bars]")).toContainText("Google");
  // Deals offer a value; contacts don't.
  await expect(page.getByLabel("Measure").locator("option")).toHaveText(["How many"]);

  await page.getByLabel("Report name").fill("Leads by source");
  await page.getByRole("button", { name: "Save report" }).click();
  await expect(page.getByRole("heading", { name: "Leads by source" })).toBeVisible();
  await expect(page.locator("[data-custom-report]")).toContainText("3 in total");

  // Edit: show it as a table.
  await page.getByRole("link", { name: "Edit" }).click();
  await expect(page.getByLabel("Report name")).toHaveValue("Leads by source");
  await page.getByLabel("Show as").selectOption("table");
  await expect(preview.locator("[data-report-table]")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  const tableEl = page.locator("[data-custom-report] [data-report-table]");
  await expect(tableEl.getByRole("row", { name: /Instagram/ })).toContainText("2");
  await expect(tableEl.getByRole("row", { name: /Total/ })).toContainText("3");

  // CSV.
  const csv = await page.request.get(await page.getByRole("link", { name: "Download CSV" }).getAttribute("href").then((h) => h!));
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain('"Lead source","Count"');
  expect(text).toContain('"Instagram","2"');

  // On my dashboard, then off again.
  await page.getByRole("button", { name: "Show on my dashboard" }).click();
  await expect(page.getByRole("button", { name: "Remove from my dashboard" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/dashboard`);
  const pinned = page.locator('[data-dashboard-report="Leads by source"]');
  await expect(pinned).toContainText("Instagram");
  await pinned.getByRole("link", { name: "Leads by source" }).click();
  await page.getByRole("button", { name: "Remove from my dashboard" }).click();
  await expect(page.getByRole("button", { name: "Show on my dashboard" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/dashboard`);
  await expect(page.locator("[data-dashboard-report]")).toHaveCount(0);

  // Listed, then deleted.
  await page.goto(`/s/${subAccountId}/reporting/custom`);
  await expect(page.locator("[data-custom-reports]")).toContainText("Contacts by lead source, last 30 days");
  await page.getByRole("link", { name: "Leads by source" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No custom reports yet")).toBeVisible();
});
