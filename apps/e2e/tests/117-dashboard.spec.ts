import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Dashboard": the account opens on its Dashboard; each person hides and reorders widgets.
test("dashboard: opens first, shows today's work, and remembers each person's layout", async ({ page }) => {
  const { agencyId, subAccountId, email } = await newWorkspace(page, "Dash");
  const [{ id: userId }] = (await db`select id from profiles where lower(email) = lower(${email})`) as unknown as [{ id: string }];
  const [{ id: contactId }] = (await db`insert into contacts (agency_id, sub_account_id, first_name, last_name, source)
    values (${agencyId}, ${subAccountId}, 'Meera', 'Nair', 'Instagram') returning id`) as unknown as [{ id: string }];
  await db`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, due_at, assigned_user_id, created_by)
    values (${agencyId}, ${subAccountId}, ${contactId}, 'Call Meera about the quote', now() - interval '1 hour', ${userId}, ${userId})`;
  await db`insert into conversations (agency_id, sub_account_id, contact_id, unread_count, last_message_at, last_message_preview)
    values (${agencyId}, ${subAccountId}, ${contactId}, 1, now(), 'Can I come at 5?')`;

  await page.goto(`/s/${subAccountId}`);
  await page.waitForURL(new RegExp(`/s/${subAccountId}/dashboard$`));
  await expect(page.getByRole("heading", { name: /^Today in / })).toBeVisible();
  const tasks = page.locator("[data-dashboard-widget=tasks]");
  await expect(tasks.getByText("Call Meera about the quote")).toBeVisible();
  await expect(tasks.getByText(/1 overdue/)).toBeVisible();
  await expect(page.locator("[data-dashboard-widget=conversations]").getByText("Can I come at 5?")).toBeVisible();
  await expect(page.locator("[data-dashboard-widget=leads]").getByText("Meera Nair")).toBeVisible();
  await expect(page.locator("[data-dashboard-widget=leads]").getByText("Instagram")).toBeVisible();
  // Money in whole rupees, as on the Payments and Deals pages, and the card links read as links.
  const numbers = page.locator("[data-dashboard-widget=numbers]");
  await expect(numbers.locator("div", { has: page.getByText("Revenue", { exact: true }) }).locator("p.text-2xl").first()).toHaveText("₹0");
  await expect(numbers.getByRole("link", { name: "Reporting" })).toHaveCSS("text-decoration-line", "underline");
  await expect(tasks.getByRole("link", { name: "All tasks" })).toHaveCSS("text-decoration-line", "underline");

  // Hide "Newest contacts" and move "Unread conversations" to the top.
  await page.getByRole("button", { name: "Customize" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Show Newest contacts").uncheck();
  for (let i = 0; i < 3; i++) await dialog.getByRole("button", { name: "Move Unread conversations up" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-dashboard-widget=leads]")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-dashboard-widget=leads]")).toHaveCount(0);
  await expect(page.locator("[data-dashboard-widget]").first()).toHaveAttribute("data-dashboard-widget", "conversations");

  // The menu links to it.
  await page.getByRole("link", { name: "Contacts" }).first().click();
  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/dashboard$`));
});
