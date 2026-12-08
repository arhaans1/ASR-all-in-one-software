import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Suggest a reply", docs/SOCIAL.md "Write with AI": both ask for the account's own AI key first and keep what's written.
test("AI writing help: Suggest a reply and Write with AI need the account's AI key", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiWriting");
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Priya', 'priya@example.com') returning id`;
  const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id, last_message_preview) values (${agencyId}, ${subAccountId}, ${contact!.id}, 'Are you open on Sunday?') returning id`;
  await db`insert into messages (agency_id, sub_account_id, conversation_id, channel, direction, body) values (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'inbound', 'Are you open on Sunday?')`;

  await page.goto(`/s/${subAccountId}/conversations?c=${c!.id}`);
  const suggest = page.getByRole("button", { name: "Suggest a reply" });
  await expect(suggest).toBeVisible();
  await suggest.click();
  await expect(page.getByText("Add your AI key first")).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  // Summarise asks for the key too.
  await page.getByRole("button", { name: "Summarise" }).click();
  await expect(page.getByText("Add your AI key first").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversation summary" })).toHaveCount(0);

  await page.goto(`/s/${subAccountId}/social/new`);
  const write = page.getByRole("button", { name: "Write with AI" });
  await expect(write).toBeDisabled();
  await page.getByLabel("What the post is about").fill("Diwali offer on teeth whitening");
  await write.click();
  await expect(page.getByText("Add your AI key first")).toBeVisible();
  // With text in the box it rewrites instead.
  await page.getByLabel("Text", { exact: true }).fill("Our clinic is open all week.");
  await expect(page.getByRole("button", { name: "Rewrite with AI" })).toBeVisible();
  await expect(page.getByLabel("How to change the text")).toBeVisible();
});
