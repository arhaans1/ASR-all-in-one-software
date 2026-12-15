import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// An agency with many client accounts: the agency home shows 60 at a time with Previous / Next and a search box, and
// the account switcher lists them a page at a time and searches them.
test("an agency with many clients: the home pages through them and searches; the switcher lists and searches them", async ({ page }) => {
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

  // The switcher lists them all (a page of rows at a time) and searches them as you type.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /ManyClients Clinic/ }).first().click();
  const panel = page.getByTestId("account-switcher");
  await expect(panel.getByText("All accounts (70)")).toBeVisible();
  await expect(panel.getByTestId("switcher-accounts").getByRole("option")).toHaveCount(60);
  await panel.getByRole("combobox").fill("client 69");
  await expect(panel.getByTestId("switcher-accounts").getByRole("option")).toHaveCount(1);
  await expect(panel.getByRole("option", { name: /Bulk client 69/ })).toBeVisible();
  // Their only agency: no "All workspaces" in the switcher (no chooser with one agency in it); Agency View opens its dashboard.
  await expect(panel.getByRole("link", { name: "All workspaces" })).toHaveCount(0);
  await panel.getByRole("combobox").fill("");
  await panel.getByRole("option", { name: /Switch to Agency View/ }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}$`));
  await page.getByRole("searchbox", { name: "Search client accounts" }).fill("client 69");
  await expect(page.locator('main a[href^="/s/"]').first()).toContainText("Bulk client 69");
});
