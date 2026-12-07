import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Filter by channel".
test("inbox: filter conversations by channel", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Channels");
  for (const [name, channel] of [["Asha", "email"], ["Ravi", "whatsapp"], ["Meera", "chat"]] as const) {
    const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, ${name}) returning id`;
    const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id, last_message_preview) values (${agencyId}, ${subAccountId}, ${contact!.id}, ${`Hi from ${name}`}) returning id`;
    await db`insert into messages (agency_id, sub_account_id, conversation_id, channel, direction, body) values (${agencyId}, ${subAccountId}, ${c!.id}, ${channel}, 'inbound', 'Hi')`;
  }

  await page.goto(`/s/${subAccountId}/conversations`);
  const list = page.locator("aside ul li a[href*=\"c=\"]");
  await expect(list).toHaveCount(3);
  const chips = page.locator("[data-channel-filter]");
  await chips.getByRole("link", { name: "WhatsApp" }).click();
  await expect(list).toHaveCount(1);
  await expect(list.first()).toContainText("Ravi");
  // The status filter keeps the channel.
  await page.getByRole("link", { name: "Unassigned" }).click();
  await expect(page).toHaveURL(/ch=whatsapp/);
  await expect(list).toHaveCount(1);
  await chips.getByRole("link", { name: "Website chat" }).click();
  await expect(list.first()).toContainText("Meera");
  await chips.getByRole("link", { name: "All channels" }).click();
  await expect(list).toHaveCount(3);
});
