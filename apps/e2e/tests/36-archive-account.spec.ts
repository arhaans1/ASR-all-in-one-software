import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("deleting a client account closes it and its booking link; restoring it from the agency brings both back", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Archive");

  // A booking link, to see that the account's public links stop and start again.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Intro call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const visitor = await browser.newPage();
  await visitor.goto(`/book/${calendarId}`);
  await expect(visitor.getByRole("heading", { name: "Intro call" })).toBeVisible();

  // Delete it from its own settings: the name must be typed.
  await page.goto(`/s/${subAccountId}/profile`);
  await page.getByRole("button", { name: "Delete account" }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByLabel(/to confirm/).fill("Archive Clinc"); // a typo
  await confirm.getByRole("button", { name: "Delete account" }).click();
  await expect(confirm.getByText(/name|match|type/i).first()).toBeVisible();
  expect((await db`select deleted_at from sub_accounts where id = ${subAccountId}`)[0]!.deleted_at).toBeNull();
  await confirm.getByLabel(/to confirm/).fill("Archive Clinic");
  await confirm.getByRole("button", { name: "Delete account" }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}\\?deleted=1`));

  // It's listed under "Deleted client accounts", not with the others, and is closed.
  const deleted = page.locator("li").filter({ hasText: "Archive Clinic" });
  await expect(page.getByText("Deleted client accounts")).toBeVisible();
  await expect(deleted.getByText(/removed for good on/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Archive Clinic/ })).toHaveCount(0);
  await page.goto(`/s/${subAccountId}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await visitor.getByRole("link", { name: "Go to the home page" }).click();
  await expect(visitor).toHaveURL(/\/login/);

  // Restore: the account and its booking link are back.
  await page.goto(`/agency/${agencyId}`);
  await page.locator("li").filter({ hasText: "Archive Clinic" }).getByRole("button", { name: "Restore" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Client account restored.").first()).toBeVisible();
  await page.reload();
  await expect(page.getByText("Deleted client accounts")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Archive Clinic/ })).toBeVisible();
  await page.goto(`/s/${subAccountId}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
  await visitor.goto(`/book/${calendarId}`);
  await expect(visitor.getByRole("heading", { name: "Intro call" })).toBeVisible();
});
