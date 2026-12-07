import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Custom reports": choices in the URL, a table with shares, the same report as CSV, fits a phone.
test("reporting: custom report grouped by source, with CSV and phone width", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Custom");
  await db`insert into contacts (agency_id, sub_account_id, first_name, source, tags, created_at) values
    (${agencyId}, ${subAccountId}, 'Asha', 'Facebook', '{vip}', now() - interval '1 day'),
    (${agencyId}, ${subAccountId}, 'Ravi', 'Facebook', '{}', now() - interval '2 days'),
    (${agencyId}, ${subAccountId}, 'Meena', 'Google', '{vip}', now() - interval '3 days')`;

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.locator("[data-custom-report-link]").click();
  await page.waitForURL(/reporting\/custom/);
  await expect(page.locator("[data-custom-report-total]")).toContainText("3");
  // Every data source is offered to the account's owner.
  await expect(page.locator("#cr-source option")).toHaveText(["Contacts (new leads)", "Deals (opportunities)", "Sales (paid orders)", "Appointments", "Form submissions"]);

  // Changing a menu reloads the report with the choice in the URL.
  await page.locator("#cr-by").selectOption("source");
  await page.waitForURL(/by=source/);
  await expect(page.locator('[data-custom-report-row="Facebook"]')).toContainText("2");
  await expect(page.locator('[data-custom-report-row="Facebook"]')).toContainText("66.7%");
  await expect(page.locator('[data-custom-report-row="Google"]')).toContainText("33.3%");
  await expect(page.locator("[data-copy-report-link]")).toBeVisible();

  // Only contacts tagged vip.
  await page.locator("#cr-tag").fill("vip");
  await page.getByRole("button", { name: "Show" }).click();
  await page.waitForURL(/tag=vip/);
  await expect(page.locator('[data-custom-report-row="Facebook"]')).toContainText("50.0%");

  // The CSV link carries the same choices.
  const href = await page.locator("[data-custom-report-csv]").getAttribute("href");
  expect(href).toContain("by=source");
  const res = await page.request.get(href!);
  expect(res.headers()["content-type"]).toContain("text/csv");
  const csv = await res.text();
  expect(csv).toContain('"Source","Count","Share %"');
  expect(csv).toContain('"Facebook","1","50"');
  expect(csv).toContain('"Total","2","100"');

  // A bad value falls back to the default instead of failing.
  await page.goto(`/s/${subAccountId}/reporting/custom?source=nope&by=drop&days=5`);
  await expect(page.locator("#cr-source")).toHaveValue("contacts");
  await expect(page.locator("#cr-by")).toHaveValue("day");

  // Phone width: no sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/reporting/custom?source=contacts&measure=count&by=source&days=30`);
  await expect(page.locator('[data-custom-report-row="Facebook"]')).toBeVisible();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  // The Reporting page header with its new "Build a report" button too.
  await page.goto(`/s/${subAccountId}/reporting`);
  await expect(page.locator("[data-custom-report-link]")).toBeVisible();
  expect(await fits()).toBe(true);
});
