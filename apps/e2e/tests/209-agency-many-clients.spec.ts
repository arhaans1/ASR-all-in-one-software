import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// An agency with many client accounts: the agency home shows 60 at a time with Previous / Next and a search box, and
// the workspace switcher lists 30 of them (the open one always among them) with a link to search the rest.
test("an agency with many clients: the home pages through them and searches; the switcher lists 30 and links to the rest", async ({ page }) => {
  test.setTimeout(120_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "ManyClients");
  // With "ManyClients Clinic" from newWorkspace, 70 accounts; it sorts last.
  await db`insert into sub_accounts (agency_id, name) select ${agencyId}, 'Bulk client ' || lpad(g::text, 2, '0') from generate_series(1, 69) g`;
  const cards = page.locator('main a[href^="/s/"]');

  await page.goto(`/agency/${agencyId}`);
  await expect(page.getByText(/^70 clients ·/)).toBeVisible();
  await expect(page.getByText("1–60 of 70")).toBeVisible();
  await expect(cards).toHaveCount(60);
  await expect(cards.first()).toContainText("Bulk client 01");
  await page.getByRole("link", { name: "Next" }).click();
  await expect(page.getByText("61–70 of 70")).toBeVisible();
  await expect(cards).toHaveCount(10);
  await expect(cards.last()).toContainText("ManyClients Clinic");

  // Search goes back to the first page and matches part of the name.
  await page.getByRole("searchbox", { name: "Search client accounts" }).fill("client 07");
  await page.waitForURL(/\?q=client\+07$/);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Bulk client 07");
  await expect(page.getByText("1 matching “client 07”")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search client accounts" }).fill("nobody here");
  await expect(page.getByText("No client account matches “nobody here”.")).toBeVisible();

  // The switcher: 30 client accounts, the open one (last by name) included, and a way to the rest.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /ManyClients Clinic/ }).first().click();
  await expect(page.getByRole("menuitem", { name: /Bulk client \d\d|ManyClients Clinic/ })).toHaveCount(30);
  await expect(page.getByRole("menuitem", { name: /ManyClients Clinic/ })).toBeVisible();
  await page.getByRole("menuitem", { name: "Search all accounts (40 more)" }).click();
  await page.waitForURL(/\/workspaces$/);
  await page.getByRole("searchbox").first().fill("client 69");
  await expect(page.getByText("Bulk client 69")).toBeVisible();
});
