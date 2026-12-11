import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/ONBOARDING-REVAMP.md §6: a client account is managed by the agency (onboarding, project tracker, the agency's
// fixed Library folders) or self-managed by the client (none of those: just the Library with their own folders).
test("account types: a self-managed account has no Onboarding or Project tabs and no fixed folders; switching both ways", async ({ page }) => {
  const { agencyId, subAccountId: managed } = await newWorkspace(page, "Types");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account
  const dashTabs = page.getByRole("navigation", { name: "Dashboard sections" });
  const libTabs = page.getByRole("navigation", { name: "Library folders" });

  // The agency's Library folder template (new managed accounts get it).
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByTestId("template-tab-ads")).toBeVisible();
  await page.getByRole("button", { name: "Add a tab" }).click();
  await page.getByLabel("Tab name").last().fill("10 Reports");
  await page.getByRole("button", { name: "Save folders" }).click();
  await expect(page.getByText("Library folders saved. New managed clients get them.")).toBeVisible();

  // A self-managed account: created from the agency, it opens on its Dashboard.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Solo Shop");
  await dialog.getByLabel("Who manages it").selectOption("self");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/dashboard/);
  const self = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  expect((await db`select management from sub_accounts where id = ${self}`)[0]!.management).toBe("self");
  expect(await db`select id from media_folders where sub_account_id = ${self}`).toHaveLength(0);

  // No Onboarding or Project overview tabs, so no tab bar at all (and their pages 404); the Library is one "Files" list.
  await expect(page.getByRole("heading", { level: 1, name: "Solo Shop" })).toBeVisible();
  await expect(dashTabs).toHaveCount(0);
  await page.goto(`/s/${self}/dashboard/project`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto(`/s/${self}/media`);
  await expect(libTabs.getByRole("link", { name: "Files" })).toBeVisible();
  await expect(libTabs.getByRole("link", { name: "01 Ads" })).toHaveCount(0);

  // The agency's list marks it.
  await page.goto(`/agency/${agencyId}`);
  await expect(page.getByText("Self-managed", { exact: true })).toHaveCount(1); // on Solo Shop's card only

  // Apply the template to existing accounts: only the managed one gets the folders.
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Apply to existing accounts" }).click();
  await expect(page.getByText("Missing folders added to 1 client account. Nothing was removed or renamed.")).toBeVisible();

  // The managed account switches to self-managed in its settings: tabs go, its fixed folders become ordinary ones.
  await page.goto(`/s/${managed}/dashboard`);
  await expect(dashTabs.getByRole("link", { name: /Onboarding/ })).toBeVisible();
  const folders = Number((await db`select count(*)::int as n from media_folders where sub_account_id = ${managed}`)[0]!.n);
  expect(folders).toBeGreaterThan(0);
  await page.goto(`/s/${managed}/profile`);
  await page.getByLabel("Who manages it").selectOption("self");
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const [after] = await db`select count(*)::int as n, count(system_key)::int as fixed from media_folders where sub_account_id = ${managed}`;
  expect(after).toMatchObject({ n: folders, fixed: 0 });
  await page.goto(`/s/${managed}/dashboard`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(dashTabs).toHaveCount(0);

  // And back: the tabs return and the same folders are fixed again (adopted by name, none added).
  await page.goto(`/s/${managed}/profile`);
  await page.getByLabel("Who manages it").selectOption("managed");
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const [back] = await db`select count(*)::int as n, count(system_key)::int as fixed from media_folders where sub_account_id = ${managed}`;
  expect(back).toMatchObject({ n: folders, fixed: folders });
  await page.goto(`/s/${managed}/dashboard`);
  await expect(dashTabs.getByRole("link", { name: /Onboarding/ })).toBeVisible();
});
