import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// "Last 7 days" are seven calendar days in the account's own time zone, today included; the tiles count the
// same days as the daily charts.
test("Reporting: tiles and charts count the same calendar days, in the account's time zone, with sources, revenue and the previous period", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Report");
  const tz = "America/Los_Angeles";
  await db`update sub_accounts set timezone = ${tz} where id = ${subAccountId}`;

  const firstDay = db`((now() at time zone ${tz})::date - 6)::timestamp at time zone ${tz}`;
  const contact = async (name: string, source: string, at: ReturnType<typeof db>) => {
    const [c] = await db<{ id: string }[]>`
      insert into contacts (agency_id, sub_account_id, first_name, source) values (${agencyId}, ${subAccountId}, ${name}, ${source}) returning id`;
    await db`update contacts set created_at = ${at} where id = ${c!.id}`;
    return c!.id;
  };
  const inside = await contact("Inside", "Instagram", db`${firstDay} + interval '1 minute'`);
  await contact("Before", "Instagram", db`${firstDay} - interval '1 minute'`);
  await contact("Today one", "Google", db`now()`);
  await contact("Today two", "", db`now()`);
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Consult', 250000) returning id`;
  await db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Consult', ${inside}, 250000, 'INR', 'razorpay', ${`r-${Date.now()}`}, 'paid', now())`;

  const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(Date.now() - offset * 86_400_000));

  await page.goto(`/s/${subAccountId}/reporting?days=7`);
  // The report's own tiles and dates (the Ads to revenue strip above them has its own).
  const tile = (label: string) => page.locator("[data-reporting-kpis] div.rounded-xl").filter({ has: page.getByText(label, { exact: true }) });
  const range = page.getByRole("navigation", { name: "Date range", exact: true });
  await expect(range.getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "page");
  await expect(tile("New leads").locator("p.text-2xl")).toHaveText("3");
  await expect(tile("New leads")).toContainText("▲ 200% vs previous period");
  await expect(tile("Sales").locator("p.text-2xl")).toHaveText("1");
  await expect(tile("Revenue").locator("p.text-2xl")).toHaveText("₹2,500.00");

  const leads = page.getByRole("img", { name: /^New leads per day:/ });
  await expect(leads).toHaveAccessibleName("New leads per day: 3 in total");
  await expect(page.getByRole("img", { name: "Revenue per day: ₹2,500.00 in total" })).toBeVisible();
  const table = page.locator("figure").filter({ has: leads }).locator("table tr");
  await expect(table).toHaveCount(7);
  await expect(table.first()).toHaveText(`${day(6)}1`);
  await expect(table.last()).toHaveText(`${day(0)}2`);

  const sources = page.locator("div").filter({ has: page.getByText("Where leads came from", { exact: true }) }).filter({ has: page.locator("ul") }).last();
  await expect(sources).toContainText("Instagram");
  await expect(sources).toContainText("Google");
  await expect(sources).toContainText("Added by the team");

  // Thirty days take in the one just before the seventh day.
  await range.getByRole("link", { name: "Last 30 days" }).click();
  await expect(page).toHaveURL(/days=30/);
  await expect(tile("New leads").locator("p.text-2xl")).toHaveText("4");
  await expect(page.getByRole("img", { name: /^New leads per day:/ })).toHaveAccessibleName("New leads per day: 4 in total");

  // Print or save as PDF: the report alone, without the app's menu, the button or the links to other reports.
  const print = page.getByRole("button", { name: "Print or save as PDF" });
  await expect(print).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(print).toBeHidden();
  await expect(page.locator("aside[data-safe-area=side]")).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Reports" })).toBeHidden();
  await expect(page.getByRole("img", { name: /^New leads per day:/ })).toBeVisible();
  await expect(range.getByRole("link", { name: "Last 30 days" })).toHaveAttribute("aria-current", "page");
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator("aside[data-safe-area=side]")).toBeVisible();
});
