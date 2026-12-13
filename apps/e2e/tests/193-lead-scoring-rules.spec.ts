import { expect, test } from "@playwright/test";
import { db, newWorkspace, tick } from "./helpers";

// docs/CONTACTS.md "Scoring rules": rules saved as automations in the "Lead scoring" folder; they score contacts.
test("Lead scoring rules: add, edit, turn off and delete; a tag adds the points", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Scoring");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Lead scoring" }).click();
  await expect(page.getByText("No scoring rules yet")).toBeVisible();

  const addRule = async (event: string, fill: () => Promise<void>, points: string) => {
    await page.getByRole("button", { name: "Add rule" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("When a contact").selectOption({ label: event });
    await fill();
    await dialog.getByLabel("Points").fill(points);
    await dialog.getByRole("button", { name: "Add rule" }).click();
    await expect(dialog).toBeHidden();
  };
  await addRule("Gets a tag", () => page.getByRole("dialog").getByLabel("Tag").fill("hot"), "20");
  await addRule("Replies (email or WhatsApp)", async () => {}, "3");
  await addRule("Unsubscribes from email", async () => {}, "-15");
  const rules = page.locator("[data-score-rules]");
  await expect(rules.getByText("Tag: hot")).toBeVisible();
  await expect(rules.getByText("+20")).toBeVisible();
  await expect(rules.getByText("−15")).toBeVisible();

  // Edit the reply rule to +5, turn it off; delete the unsubscribe rule.
  await page.getByRole("button", { name: "Edit Replies (email or WhatsApp)" }).click();
  await page.getByRole("dialog").getByLabel("Points").fill("5");
  await page.getByRole("dialog").getByRole("button", { name: "Save rule" }).click();
  await expect(rules.getByText("+5")).toBeVisible();
  const reply = rules.locator("[data-score-rule]").filter({ hasText: "Replies" });
  await reply.getByRole("button", { name: "Turn off" }).click();
  await expect(reply.getByText("Off", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete Unsubscribes from email" }).click();
  await expect(rules.getByText("−15")).toHaveCount(0);

  const wfs = await db<{ name: string; status: string; folder: string }[]>`select name, status, folder from workflows where sub_account_id = ${subAccountId} order by created_at`;
  expect(wfs).toEqual([
    { name: "Gets a tag: hot (+20)", status: "active", folder: "Lead scoring" },
    { name: "Replies (email or WhatsApp) (+5)", status: "paused", folder: "Lead scoring" },
  ]);

  // A contact who gets the tag scores 20.
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Hema') returning id`;
  await db`update contacts set tags = array['hot'] where id = ${c!.id}`;
  await tick();
  await expect.poll(async () => (await db<{ lead_score: number }[]>`select lead_score from contacts where id = ${c!.id}`)[0]!.lead_score).toBe(20);
  // The automations list shows them in their folder.
  await page.goto(`/s/${subAccountId}/automations`);
  await page.locator("[data-folder-row='Lead scoring']").getByRole("link").click();
  await expect(page.getByText("Gets a tag: hot (+20)")).toBeVisible();
});
