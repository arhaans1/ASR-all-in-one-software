import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md "Deals list view": search, sort, open a deal, and bulk move / status / delete.
test("Deals list view: search, sort, open, bulk move, mark won and delete", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "DealList");
  const [pipeline] = await db<{ id: string }[]>`select id from pipelines where sub_account_id = ${subAccountId}`;
  const stages = await db<{ id: string; name: string }[]>`select id, name from pipeline_stages where pipeline_id = ${pipeline!.id} order by position`;
  const contact = async (first: string, email: string) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, ${first}, ${email}) returning id`;
    return c!.id;
  };
  const priya = await contact("Priya", "priya@example.com");
  const rahul = await contact("Rahul", "rahul@example.com");
  const deal = (title: string, contactId: string, value: number, stage: number) =>
    db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
      values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stages[stage]!.id}, ${contactId}, ${title}, ${value})`;
  await deal("Website", priya, 45000, 0);
  await deal("Ads retainer", priya, 60000, 1);
  await deal("Coaching", rahul, 25000, 2);

  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("link", { name: "List", exact: true }).click();
  await expect(page).toHaveURL(/view=list/);
  const titles = () => page.locator("[data-deal-row]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-deal-row")));

  // Sort by value, highest first.
  await page.locator("[data-deal-table] thead").getByRole("button", { name: "Value" }).click();
  await expect.poll(titles).toEqual(["Ads retainer", "Website", "Coaching"]);
  // Search by the contact's email.
  await page.getByLabel("Search deals").fill("rahul@");
  await expect.poll(titles).toEqual(["Coaching"]);
  await page.getByLabel("Search deals").fill("");

  // A row opens the deal.
  await page.locator('[data-deal-row="Coaching"]').getByRole("button", { name: "Coaching" }).click();
  await expect(page.getByRole("dialog")).toContainText("Rahul");
  await page.keyboard.press("Escape");

  // Bulk: move two deals to "Negotiation".
  await page.getByLabel("Select Website").check();
  await page.getByLabel("Select Coaching").check();
  await expect(page.locator("[data-deal-bulk]")).toContainText("2 selected");
  await page.getByLabel("Move to stage").selectOption({ label: "Negotiation" });
  await expect(page.getByText("2 deals updated.")).toBeVisible();
  await expect(page.locator('[data-deal-row="Website"] td').nth(3)).toHaveText("Negotiation");
  await expect(page.locator('[data-deal-row="Coaching"] td').nth(3)).toHaveText("Negotiation");

  // Bulk: mark one won; it leaves the open list and shows under Won, still in the list view.
  await page.getByLabel("Select Coaching").check();
  await page.getByLabel("Set status").selectOption({ label: "Mark won" });
  await expect(page.getByText("1 deal updated.")).toBeVisible();
  await expect(page.locator('[data-deal-row="Coaching"]')).toHaveCount(0);
  await page.getByRole("link", { name: "Won", exact: true }).click();
  await expect(page).toHaveURL(/status=won.*view=list|view=list.*status=won/);
  await expect(page.locator('[data-deal-row="Coaching"]')).toBeVisible();

  // Bulk: delete, after confirming.
  await page.getByRole("link", { name: "Open", exact: true }).click();
  await page.getByLabel("Select all deals").check();
  await page.locator("[data-deal-bulk]").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete deals" }).click();
  await expect(page.getByText("2 deals deleted.")).toBeVisible();
  await expect(page.locator("[data-deal-row]")).toHaveCount(0);
  const left = await db`select title, status from opportunities where sub_account_id = ${subAccountId}`;
  expect(left).toEqual([{ title: "Coaching", status: "won" }]);
});
