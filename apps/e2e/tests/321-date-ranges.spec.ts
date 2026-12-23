import { expect, test } from "@playwright/test";
import { db, newWorkspace, pickCustomDates, pickDates } from "./helpers";

// docs/DATE-RANGES.md: the same date picker on every screen, in the account's time zone, with old links still working.
test("date picker: dashboard, transactions, contacts, appointments and activity", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Dates");
  const tz = "Asia/Kolkata";
  const day = (ago: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(Date.now() - ago * 86_400_000));
  // One contact and one sale a minute after midnight today in India, one a minute before it (yesterday), one long ago.
  const at = [`${day(0)}T00:01:00+05:30`, `${day(1)}T23:59:00+05:30`, `${day(60)}T12:00:00+05:30`];
  const names = ["Aarav", "Bhavna", "Chirag"];
  for (const [i, when] of at.entries()) {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, created_at) values (${agencyId}, ${subAccountId}, ${names[i]!}, ${when}) returning id`;
    await db`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, created_at, contact_id, customer)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Course', 10000, 'INR', 'razorpay', ${`pay_${subAccountId}_${i}`}, 'paid', ${when}, ${when}, ${c!.id}, ${db.json({ name: names[i]! })})`;
  }
  const base = `/s/${subAccountId}`;

  // Dashboard: its numbers for the dates picked.
  await page.goto(`${base}/dashboard`);
  const leads = page.locator('[data-dashboard-widget="numbers"] div.rounded-xl').filter({ hasText: "New leads" }).locator("p.text-2xl");
  await expect(leads).toHaveText("2");
  await pickDates(page, "today");
  await expect(page).toHaveURL(/range=today/);
  await expect(leads).toHaveText("1");
  await pickDates(page, "yesterday");
  await expect(leads).toHaveText("1");
  await pickDates(page, "90d");
  await expect(leads).toHaveText("3");

  // Transactions: a filter form, so the dates go with Apply; the last day is included.
  await page.goto(`${base}/payments/transactions`);
  const sales = page.locator("tbody tr").filter({ hasText: "Course" });
  await expect(sales).toHaveCount(3);
  await pickCustomDates(page, day(60), day(1), "Transaction dates");
  await page.locator("[data-transaction-filters]").getByRole("button", { name: /Apply|Filter/ }).click();
  await expect(page).toHaveURL(new RegExp(`from=${day(60)}&to=${day(1)}`));
  await expect(sales).toHaveCount(2);

  // Links from before the presets.
  await page.goto(`${base}/payments/transactions?from=${day(0)}`);
  await expect(sales).toHaveCount(1);
  await page.goto(`${base}/reporting?days=90`);
  await expect(page.getByRole("button", { name: "Date range: Last 90 days", exact: true })).toBeVisible();

  // Contacts: the smart list filters.
  await page.goto(`${base}/contacts`);
  await page.getByRole("button", { name: /^Filters/ }).first().click();
  await pickDates(page, "yesterday", "Added");
  await page.getByRole("button", { name: "Show contacts" }).click();
  await expect(page.getByText("Added: Yesterday")).toBeVisible();
  await expect(page.getByRole("link", { name: "Bhavna" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Aarav" })).toHaveCount(0);

  // Appointments: Upcoming and Past next to the same presets.
  await page.goto(`${base}/calendars?tab=list`);
  await expect(page.getByRole("button", { name: "Date range: Upcoming" })).toBeVisible();
  await pickDates(page, "this_week");
  await expect(page).toHaveURL(/range=this_week/);
  await pickDates(page, "all");
  await expect(page.getByRole("button", { name: "Date range: Any time" })).toBeVisible();

  // Activity: any day of the log.
  await page.goto(`${base}/activity`);
  await pickCustomDates(page, day(3), day(2));
  await expect(page.getByText("No activity yet")).toBeVisible();
  await pickDates(page, "today");
  await expect(page.locator("time").first()).toBeVisible();
});
