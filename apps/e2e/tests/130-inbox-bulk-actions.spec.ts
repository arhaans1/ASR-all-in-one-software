import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Bulk actions".
test("inbox: tick conversations and change them all at once", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BulkInbox");
  const ids: Record<string, string> = {};
  for (const name of ["Asha", "Ravi", "Meera"]) {
    const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, ${name}) returning id`;
    const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id, last_message_preview, unread_count) values (${agencyId}, ${subAccountId}, ${contact!.id}, ${`Hi from ${name}`}, 2) returning id`;
    ids[name] = c!.id as string;
  }

  await page.goto(`/s/${subAccountId}/conversations`);
  const bar = page.locator("[data-bulk-bar]");
  await page.getByLabel("Select Asha").check();
  await page.getByLabel("Select Ravi").check();
  await expect(bar).toContainText("2 selected");
  await bar.getByLabel("Bulk action").selectOption("read");
  await bar.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("2 conversations updated.")).toBeVisible();
  await expect(bar).toContainText("Select");
  await expect.poll(async () => (await db`select unread_count from conversations where id = ${ids.Asha!}`)[0]!.unread_count).toBe(0);
  expect((await db`select unread_count from conversations where id = ${ids.Meera!}`)[0]!.unread_count).toBe(2);

  // Select all, then assign to me.
  await bar.getByLabel("Select all conversations").check();
  await expect(bar).toContainText("3 selected");
  const me = await bar.locator("option", { hasText: "(you)" }).getAttribute("value");
  await bar.getByLabel("Bulk action").selectOption(me!);
  await bar.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("3 conversations updated.")).toBeVisible();
  await expect.poll(async () => (await db`select count(*)::int as n from conversations where sub_account_id = ${subAccountId} and assigned_user_id is not null`)[0]!.n).toBe(3);

  // Closing takes them off the Open list. The list refreshes after the last change: wait for it before ticking again.
  await expect(bar).not.toContainText("selected");
  await page.getByLabel("Select Meera").check();
  await expect(bar).toContainText("1 selected");
  await bar.getByLabel("Bulk action").selectOption("close");
  await bar.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("1 conversation updated.")).toBeVisible();
  await expect(page.locator('aside ul li a[href*="c="]')).toHaveCount(2);
  expect((await db`select status from conversations where id = ${ids.Meera!}`)[0]!.status).toBe("closed");
});
