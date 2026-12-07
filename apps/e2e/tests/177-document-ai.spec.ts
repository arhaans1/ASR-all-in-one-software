import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * Proposal → "Write with AI" under the text (docs/DOCUMENTS.md "Write with AI"). No AI provider is reached in tests:
 * without the account's AI key it says how to add one and the text is left as it was; the text still saves.
 */
test("documents: Write with AI on a proposal asks for the AI key; the text still saves", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "DocAi");
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("proposal");
  await nd.getByLabel("Title").fill("Meta ads plan");
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const ai = page.getByTestId("document-ai");
  await expect(ai.getByRole("button", { name: "Write with AI" })).toBeVisible();
  await page.getByLabel("Proposal text").fill("We will run Meta ads for three months.");
  await expect(ai.getByRole("button", { name: "Improve with AI" })).toBeVisible();
  await ai.getByLabel("Write with AI").fill("make it friendlier");
  await ai.getByRole("button", { name: "Improve with AI" }).click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(page.getByLabel("Proposal text")).toHaveValue("We will run Meta ads for three months.");
  await expect(ai.getByLabel("Write with AI")).toHaveValue("make it friendlier");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db<{ body: string | null }[]>`select body from billing_documents where id = ${id}`)[0]!.body).toBe("We will run Meta ads for three months.");
});
