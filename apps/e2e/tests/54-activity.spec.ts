import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("activity: filters by account and change; paging with Older activity shows every entry once", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Audit");

  // A contact added by hand, then edited.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("First name").fill("Ritika");
  await dlg.getByLabel("Email").fill("ritika.audit@gmail.com");
  await dlg.getByRole("button", { name: "Add contact" }).click();
  await expect.poll(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = 'ritika.audit@gmail.com'`).length).toBe(1);

  // Filtered to the clinic and "Added": the contact is there, no updates.
  await page.goto(`/agency/${agencyId}/activity`);
  await page.getByLabel("Client account").selectOption({ label: "Audit Clinic" });
  await page.getByLabel("Action").selectOption("insert");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page).toHaveURL(/action=insert/);
  const feed = page.locator("ol.space-y-4");
  await expect(feed.getByRole("listitem").filter({ hasText: "Ritika" }).first()).toContainText("Audit Owner");
  await expect(feed.getByRole("listitem").filter({ hasText: /\bupdated\b/ })).toHaveCount(0);

  // Every page, unfiltered: setting up the agency and its account logs many rows at the same moment, and none may be
  // skipped or repeated at a page's edge.
  const n = (await db<{ n: number }[]>`select count(*)::int as n from audit_log where agency_id = ${agencyId}`)[0]!.n;
  expect(n).toBeGreaterThan(50);
  await page.goto(`/agency/${agencyId}/activity`);
  const items = page.locator("ol.space-y-4 > li");
  let shown = 0;
  for (let i = 0; i < 20; i++) {
    await expect(items.first()).toBeVisible();
    shown += await items.count();
    const older = page.getByRole("link", { name: /Older activity/ });
    if (!(await older.count())) break;
    const url = page.url();
    await older.click();
    await page.waitForURL((u) => u.toString() !== url);
  }
  expect(shown).toBe(n);
});
