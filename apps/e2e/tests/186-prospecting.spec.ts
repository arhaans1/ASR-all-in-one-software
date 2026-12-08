import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// The prospect's website is served by the mock server (93.184.216.34 is routed to it by fetch-preload.mjs).
test("prospecting: audit a prospect's website, read the report, print it and delete it", async ({ page }) => {
  const { agencyId } = await newWorkspace(page, "Prospecting");
  await page.goto(`/agency/${agencyId}/prospecting`);
  await expect(page.getByRole("heading", { name: "Prospecting" })).toBeVisible();
  await expect(page.getByText("No audits yet")).toBeVisible();

  // A private address is refused with a plain message.
  await page.getByRole("button", { name: "New audit" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Intranet");
  await dialog.getByLabel("Website").fill("https://127.0.0.1/");
  await dialog.getByRole("button", { name: "Run audit" }).click();
  await expect(dialog.getByText(/isn't public/)).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "New audit" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Green Leaf Yoga Studio");
  await dialog.getByLabel("Website").fill("93.184.216.34");
  await dialog.getByRole("button", { name: "Run audit" }).click();

  // The report: overall score, areas, and what to fix.
  await expect(page).toHaveURL(new RegExp(`/agency/${agencyId}/prospecting/[0-9a-f-]{36}$`));
  const report = page.locator("[data-prospect-report]");
  await expect(report.getByRole("heading", { name: "Green Leaf Yoga Studio" })).toBeVisible();
  await expect(report.getByText("https://93.184.216.34/")).toBeVisible();
  await expect(report.getByText(/Prepared by Prospecting Agency/)).toBeVisible();
  const check = (key: string) => report.locator(`[data-check="${key}"]`);
  await expect(check("title")).toHaveAttribute("data-pass", "yes");
  await expect(check("mobile")).toHaveAttribute("data-pass", "yes");
  await expect(check("call")).toHaveAttribute("data-pass", "yes");
  await expect(check("robots")).toHaveAttribute("data-pass", "yes");
  await expect(check("form")).toHaveAttribute("data-pass", "no");
  await expect(check("form")).toContainText("How to fix: Add a short enquiry form");
  await expect(check("pixel")).toHaveAttribute("data-pass", "no");
  await expect(check("alt")).toContainText("0 of 1 images described");
  await expect(check("sitemap")).toHaveAttribute("data-pass", "no");
  const score = Number(await report.locator("[data-overall-score]").getAttribute("data-overall-score"));
  expect(score).toBeGreaterThan(10);
  expect(score).toBeLessThan(50);
  await expect(report.getByText("Poor", { exact: true })).toBeVisible();
  await expect(report.locator("[data-category-score]")).toHaveCount(4);

  // The printable copy (no app menus) for the prospect.
  const printable = await page.getByRole("link", { name: "Printable report" }).getAttribute("href");
  await page.goto(printable!);
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
  await expect(page.locator("[data-prospect-report]").getByRole("heading", { name: "Green Leaf Yoga Studio" })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);

  // The list, then delete.
  await page.goto(`/agency/${agencyId}/prospecting`);
  const row = page.locator('[data-audit="Green Leaf Yoga Studio"]');
  await expect(row).toContainText("93.184.216.34");
  await expect(row).toContainText(`${score} · Poor`);
  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Delete the audit of Green Leaf Yoga Studio" }).click();
  await expect(page.getByText("No audits yet")).toBeVisible();
});
