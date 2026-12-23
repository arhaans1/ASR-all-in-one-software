import { expect, test } from "@playwright/test";
import { db, newWorkspace, pickCustomDates, pickDates } from "./helpers";

// docs/CONTACTS.md "Deal filters": owner, contact tag, source, value and date added, on the board and the list.
test("Deals: filter the board and the list by owner, tag, source, value and date added", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "DealFilters");
  const [pipeline] = await db<{ id: string }[]>`select id from pipelines where sub_account_id = ${subAccountId}`;
  const [stage] = await db<{ id: string }[]>`select id from pipeline_stages where pipeline_id = ${pipeline!.id} order by position limit 1`;
  const [owner] = await db<{ user_id: string }[]>`select user_id from memberships where agency_id = ${agencyId} limit 1`;
  const contact = async (first: string, tags: string[], source: string | null) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, tags, source)
      values (${agencyId}, ${subAccountId}, ${first}, ${tags}, ${source}) returning id`;
    return c!.id;
  };
  const priya = await contact("Priya", ["VIP"], "Facebook");
  const rahul = await contact("Rahul", [], null);
  const deal = (title: string, contactId: string, value: number, ownerId: string | null, daysAgo: number) =>
    db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, owner_user_id, created_at)
      values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage!.id}, ${contactId}, ${title}, ${value}, ${ownerId}, now() - make_interval(days => ${daysAgo}))`;
  await deal("Website", priya, 45000, owner!.user_id, 2);
  await deal("Ads", priya, 9000, null, 40);
  await deal("Coaching", rahul, 25000, owner!.user_id, 100);

  await page.goto(`/s/${subAccountId}/opportunities`);
  const cards = page.locator("[data-deal-card]");
  await expect(cards).toHaveCount(3);
  await page.getByRole("button", { name: "Filters", exact: true }).click();

  await page.getByLabel("Filter by tag").selectOption("VIP");
  await expect(cards).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await page.getByLabel("Filter by owner").selectOption({ label: "No owner" });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Ads");

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(cards).toHaveCount(3);
  await page.getByLabel("Filter by source").selectOption({ label: "No source" });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Coaching");
  await page.getByLabel("Filter by source").selectOption({ label: "Any source" });

  await page.getByLabel("Minimum value").fill("10000");
  await page.getByLabel("Minimum value").press("Enter");
  await expect(cards).toHaveCount(2);
  // The date is in the address (the server loads those deals); the other filters stay.
  await pickDates(page, "30d", "Filter by date added");
  await expect(page).toHaveURL(/range=30d/);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Website");
  await expect(page.getByRole("button", { name: "Filters (2)" })).toBeVisible();
  // The board, list and status links, and the export, keep the dates.
  await expect(page.locator("[data-deal-export]")).toHaveAttribute("href", /range=30d/);

  // Custom dates: the 40 day old deal's own day, both ends included.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 40 * 86_400_000));
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(cards).toHaveCount(3);
  await expect(page).not.toHaveURL(/range=/);
  await pickCustomDates(page, day, day, "Filter by date added");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Ads");
  await page.reload();
  await expect(cards).toHaveCount(1);

  // The list view filters too.
  await page.goto(`/s/${subAccountId}/opportunities?view=list`);
  await expect(page.locator("[data-deal-row]")).toHaveCount(3);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Filter by tag").selectOption("VIP");
  await expect(page.locator("[data-deal-row]")).toHaveCount(2);
  await page.getByLabel("Maximum value").fill("10000");
  await page.getByLabel("Maximum value").press("Enter");
  await expect(page.locator("[data-deal-row]")).toHaveCount(1);
  await expect(page.locator('[data-deal-row="Ads"]')).toBeVisible();
  await page.getByLabel("Filter by owner").selectOption({ label: "No owner" });
  await page.getByLabel("Filter by owner").selectOption({ index: 1 });
  await expect(page.getByText("No deals match your filters.")).toBeVisible();
});
