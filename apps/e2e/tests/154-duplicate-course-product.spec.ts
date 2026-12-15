import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/DUPLICATE.md: Duplicate on a course makes a draft copy with its modules and lessons, without its students.
test("duplicate a course (a draft copy with the same lessons, no students), a product and a page", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "DupCourse");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Pregnancy yoga");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const original = page.url();
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Breathing basics");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Pregnancy yoga (copy)" })).toBeVisible();
  expect(page.url()).not.toBe(original.split("?")[0]);
  await expect(page.getByText("Draft — students can't see it yet")).toBeVisible();
  await expect(page.getByText("Breathing basics")).toBeVisible();
  await page.goto(`/s/${subAccountId}/courses`);
  await expect(page.getByText("Pregnancy yoga (copy)")).toBeVisible();

  // Products: Duplicate adds "(copy)" with the same price.
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  await page.getByRole("dialog").getByLabel("Key id").fill("rzp_test_e2e154");
  await page.getByRole("dialog").getByLabel("Key secret").fill("e2e_test_secret");
  await page.getByRole("dialog").getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await page.getByRole("dialog").getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Yoga workshop");
  await dialog.getByLabel("Price", { exact: true }).fill("499");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Duplicate Yoga workshop" }).click();
  await expect(page.getByText('Added "Yoga workshop (copy)".')).toBeVisible();
  const rows = await db<{ name: string; amount: number }[]>`select name, amount from products where sub_account_id = ${subAccountId} order by created_at`;
  expect(rows).toEqual([{ name: "Yoga workshop", amount: 49900 }, { name: "Yoga workshop (copy)", amount: 49900 }]);

  // Pages: More → Duplicate opens a draft copy at "<address>-copy".
  const slug = `offer-${Date.now().toString(36)}`;
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const newPage = page.getByRole("dialog");
  await newPage.getByRole("radio", { name: "Start blank" }).click();
  await newPage.getByLabel("Page name").fill("Yoga offer");
  await newPage.getByLabel("Web address").fill(slug);
  await newPage.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageUrl = page.url();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
  // The editor re-renders once the publish is saved, which can close a menu opened at that moment: open it again.
  await expect(async () => {
    if (!(await page.getByRole("menuitem", { name: "Duplicate" }).isVisible())) await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByText("Copy made. It's a draft until you publish it.")).toBeVisible();
  await expect.poll(() => page.url()).not.toBe(pageUrl);
  const pagesRows = await db<{ title: string; slug: string; published: boolean }[]>`
    select title, slug, published_at is not null as published from pages where sub_account_id = ${subAccountId} order by created_at`;
  expect(pagesRows).toEqual([
    { title: "Yoga offer", slug, published: true },
    { title: "Yoga offer (copy)", slug: `${slug}-copy`, published: false },
  ]);
});
