import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("templates: save a client account's setup and start a new account from it, as drafts; deleting asks first", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Tmpl");

  // The setup to copy: a custom value, a published page and an automation that's on.
  await page.goto(`/s/${subAccountId}/custom-values`);
  await page.getByRole("button", { name: "Add value" }).first().click();
  const cv = page.getByRole("dialog");
  await cv.getByLabel("Name").fill("Clinic phone");
  await cv.getByLabel("Value").fill("080 4567 8900");
  await cv.getByRole("button", { name: "Add value" }).click();
  await expect(cv).toBeHidden();

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const np = page.getByRole("dialog");
  await np.getByRole("radio", { name: "Start blank" }).click();
  await np.getByLabel("Page name").fill("Whitening offer");
  await np.getByLabel("Web address").fill("whitening");
  await np.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Welcome");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Add tag" }).click();
  await page.getByLabel("Tag", { exact: true }).fill("welcomed");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  // Save it as a template.
  await page.goto(`/agency/${agencyId}/templates`);
  await expect(page.getByText("No templates yet")).toBeVisible();
  await page.getByRole("button", { name: "New template" }).first().click();
  const nt = page.getByRole("dialog");
  await nt.getByLabel("Name").fill("Clinic starter");
  await nt.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  const card = page.locator("div.rounded-xl").filter({ hasText: "Clinic starter" }).last();
  await expect(card).toContainText("From Tmpl Clinic");
  await expect(card).toContainText("1 values");
  await expect(card).toContainText("1 pages");
  await expect(card).toContainText("1 automations");

  // A new client account from it: the value, the page (unpublished) and the automation (off).
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const na = page.getByRole("dialog");
  await na.getByLabel("Business name").fill("Second Clinic");
  await na.getByLabel("Start from a template").selectOption({ label: "Clinic starter" });
  await na.getByRole("button", { name: "Create" }).click();
  // The free plan has room for one client account, and says so in good English.
  await expect(na.getByText("Your agency plan allows 1 client account.", { exact: true })).toBeVisible();
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  await na.getByRole("button", { name: "Create" }).click();
  await page.waitForURL((url) => /\/s\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.includes(subAccountId));
  const second = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  expect((await db`select value from custom_values where sub_account_id = ${second} and name = 'Clinic phone'`)[0]?.value).toBe("080 4567 8900");
  expect((await db`select slug, published_at from pages where sub_account_id = ${second}`)).toEqual([{ slug: "whitening", published_at: null }]);
  expect((await db`select name, status from workflows where sub_account_id = ${second}`).map((w) => [w.name, w.status])).toEqual([["Welcome", "draft"]]);
  // The source account is untouched.
  expect((await db`select status from workflows where sub_account_id = ${subAccountId}`)[0]!.status).toBe("active");
  await page.goto(`/s/${second}/pages`);
  await expect(page.getByRole("link", { name: /Whitening offer/ }).first()).toBeVisible();

  // Deleting asks first: Cancel keeps it, OK deletes it.
  await page.goto(`/agency/${agencyId}/templates`);
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Delete Clinic starter" }).click();
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "Delete Clinic starter" })).toBeVisible();
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Accounts already made from it keep their setup.");
    void d.accept();
  });
  await page.getByRole("button", { name: "Delete Clinic starter" }).click();
  await expect(page.getByText("No templates yet")).toBeVisible();
  // The account made from it keeps its setup.
  expect((await db`select count(*)::int n from pages where sub_account_id = ${second}`)[0]!.n).toBe(1);
});
