import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// The help center (docs/SUPPORT.md): support staff write articles in the super admin panel; everyone reads published
// ones from Help in their agency or client account, with search; drafts stay hidden.
test("Help center: staff write and publish an article; agencies and client accounts search and read it", async ({ page }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Helpdesk");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support')`;
  const slug = unique("refunds").toLowerCase().replace(/[^a-z0-9]+/g, "-");

  // Super admin → Help articles → New article (a draft first).
  await page.goto("/admin/help");
  await expect(page.getByRole("heading", { name: "Help", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "New article" }).click();
  await page.getByLabel("Title").fill("Refund an order");
  await page.getByLabel("Address").fill(slug);
  await page.getByLabel("Summary").fill("Give a buyer their money back, in full or in part.");
  await page.getByLabel("Area").fill("payments");
  await page.getByLabel("Article").fill("## Refund an order\n\n1. Open **Payments → Orders**.\n2. Click **Refund**.\n\nSee also [Help](/help).");
  await page.getByRole("button", { name: "Create article" }).click();
  await page.waitForURL(/\/admin\/help\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();

  // A draft isn't in the client account's help (for people who aren't support staff).
  await db`delete from platform_admins where user_id = ${me!.id}`;
  // (The built-in guides can match "refund" too; the draft itself must not be listed.)
  await page.goto(`/s/${subAccountId}/help?q=refund`);
  await expect(page.getByRole("searchbox", { name: "Search help" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Refund an order" })).toHaveCount(0);
  await page.goto(`/s/${subAccountId}/help/${slug}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support')`;

  // Published: found by search (prefix too), opened, links stay inside the account.
  await page.goto("/admin/help?q=refund");
  await page.getByRole("link", { name: "Refund an order" }).click();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Published (people can read it)").check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select published from kb_articles where slug = ${slug}`)[0]!.published).toBe(true);

  // Help is in the user menu (and the help chat), not a sidebar item.
  await page.goto(`/s/${subAccountId}/dashboard`);
  await page.getByRole("button", { name: /Helpdesk Owner/ }).first().click();
  await page.getByRole("menuitem", { name: "Help" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/help$`));
  await page.getByRole("searchbox", { name: "Search help" }).fill("refun");
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Refund an order" }).click();
  await expect(page.getByRole("heading", { name: "Refund an order" }).first()).toBeVisible();
  await expect(page.locator(".doc-prose strong").first()).toHaveText("Payments → Orders");
  await expect(page.locator(".doc-prose a")).toHaveAttribute("href", `/s/${subAccountId}/help`);

  // The agency's help shows client-account articles too.
  await page.goto(`/agency/${agencyId}/help?q=refund`);
  await expect(page.getByRole("link", { name: "Refund an order" })).toBeVisible();

  // Customers can't reach the editor.
  await db`delete from platform_admins where user_id = ${me!.id}`;
  await page.goto("/admin/help");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
