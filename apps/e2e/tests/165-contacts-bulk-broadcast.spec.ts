import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

/**
 * Contacts list → "Send broadcast" (GHL's bulk send): the ticked contacts become a draft broadcast's audience, the
 * broadcast editor opens to write the message, and the count shows only those contacts (minus anyone without an email).
 */
test("contacts list: Send broadcast to the ticked contacts opens a draft broadcast for exactly them", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BulkCast");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const ids = { agency_id: sub!.agency_id as string, sub_account_id: subAccountId };
  for (const [first, email] of [["Anil", true], ["Bina", true], ["Chitra", false], ["Dinesh", true]] as const) {
    await db`insert into contacts ${db({ ...ids, first_name: first, last_name: "Test", email: email ? `${unique(first.toLowerCase())}@gmail.com` : null, phone: email ? null : "+919876543210" })}`;
  }

  await page.goto(`/s/${subAccountId}/contacts`);
  for (const name of ["Anil Test", "Bina Test", "Chitra Test"]) await page.getByRole("checkbox", { name: `Select ${name}` }).check();
  await page.getByRole("button", { name: "Send broadcast" }).click();
  const dialog = page.getByRole("dialog", { name: "Send a broadcast to 3 contacts?" });
  await dialog.getByRole("button", { name: "Write the message" }).click();

  await page.waitForURL(new RegExp(`/s/${subAccountId}/broadcasts/[0-9a-f-]{36}$`));
  const picked = page.locator("[data-broadcast-picked]");
  await expect(picked).toContainText("3 contacts picked on the Contacts list");
  // Email: Chitra has no email address, Dinesh wasn't ticked.
  await expect(page.getByText(/^2$/).first()).toBeVisible();
  const [b] = await db`select name, status, audience from broadcasts where sub_account_id = ${subAccountId}`;
  expect(b).toMatchObject({ status: "draft", name: expect.stringMatching(/^3 picked contacts \(/) });
  expect((b!.audience as { contactIds: string[] }).contactIds).toHaveLength(3);

  // Back to the normal audience: everyone with an email (3).
  await picked.getByRole("button", { name: "Send to tags or a smart list instead" }).click();
  await expect(page.locator("[data-broadcast-picked]")).toHaveCount(0);
  await expect(page.getByLabel("Smart list")).toBeVisible();
  await expect(page.getByText(/^3$/).first()).toBeVisible();
  await expect.poll(async () => ((await db`select audience from broadcasts where sub_account_id = ${subAccountId}`)[0]!.audience as { contactIds: unknown }).contactIds).toBeNull();
});
