import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * Contact page → "Summarise with AI" (docs/CONTACTS.md "Summarise with AI"). No AI provider is reached in tests:
 * without the account's AI key it says how to add one and nothing is shown or saved.
 */
test("contact: Summarise with AI asks for the account's AI key", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ContactAi");
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Meera', 'meera@example.com') returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const card = page.getByTestId("ai-summary");
  await expect(card.getByText("AI summary")).toBeVisible();
  await card.getByRole("button", { name: "Summarise with AI" }).click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(card.getByRole("status")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Summarise with AI" })).toBeEnabled();
});
