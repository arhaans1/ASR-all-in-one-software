import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

/**
 * AI writing help with the account's own AI key (docs/CONVERSATIONS.md "Suggest a reply", docs/SOCIAL.md "Write with AI").
 * No AI provider is reached in tests: without a key both buttons explain how to add one, and nothing is sent or saved.
 */
test("Suggest reply in the inbox and Write with AI in the social planner ask for the account's AI key", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiWrite");
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Meera', ${`${unique("meera")}@gmail.com`}) returning id`;
  const [cv] = await db<{ id: string }[]>`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${c!.id}) returning id`;
  await db`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body) values (${agencyId}, ${subAccountId}, ${cv!.id}, 'inbound', 'email', 'Do you have evening classes?')`;

  await page.goto(`/s/${subAccountId}/conversations?c=${cv!.id}`);
  await page.getByLabel("Send as").selectOption("email");
  await page.getByLabel("Message").fill("offer Monday 6 pm");
  await page.getByRole("button", { name: "Suggest reply" }).click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveValue("offer Monday 6 pm"); // left as it was
  // Not offered on internal notes.
  await page.getByLabel("Send as").selectOption("note");
  await expect(page.getByRole("button", { name: "Suggest reply" })).toHaveCount(0);

  await page.goto(`/s/${subAccountId}/social/new`);
  const ai = page.getByTestId("social-ai");
  await expect(ai.getByRole("button", { name: "Write with AI" })).toBeDisabled();
  await ai.getByLabel("Write with AI").fill("Diwali offer on whitening");
  await ai.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await page.getByLabel("Text").fill("We are open on Sunday");
  await expect(ai.getByRole("button", { name: "Improve with AI" })).toBeEnabled();
});
