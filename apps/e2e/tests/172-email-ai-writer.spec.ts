import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * "Write with AI" in the email designer (docs/EMAIL-TEMPLATES.md "Write with AI"). No AI provider is reached in tests:
 * without the account's AI key it says how to add one, and the design is left as it was.
 */
test("email designer: Write with AI on a new email, Improve with AI once it has words; asks for the account's AI key", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "EmailAi");
  await page.goto(`/s/${subAccountId}/broadcasts/templates/new`);
  const ai = page.getByTestId("email-ai");
  // A blank design is written from scratch: a description is needed first.
  await expect(ai.getByRole("button", { name: "Write with AI" })).toBeDisabled();
  await ai.getByLabel("Write with AI").fill("Invite past students to the March batch");
  await ai.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.getByText(/Add your AI key first/)).toBeVisible();
  await expect(ai.getByLabel("Write with AI")).toHaveValue("Invite past students to the March batch"); // kept to try again

  // Once the email has its own words, the button improves them (no description needed) and asks before replacing.
  await page.getByRole("button", { name: /^text\s*Write your message/i }).click();
  await page.getByLabel("Text", { exact: true }).fill("Our new batch starts soon.");
  await ai.getByLabel("Write with AI").fill("");
  page.once("dialog", (d) => void d.accept());
  await ai.getByRole("button", { name: "Improve with AI" }).click();
  await expect(page.getByText(/Add your AI key first/).first()).toBeVisible();
  await expect(page.getByLabel("Text", { exact: true })).toHaveValue("Our new batch starts soon.");

  // Custom HTML emails have no AI box.
  await page.getByRole("button", { name: "Custom HTML" }).click();
  await expect(ai).toHaveCount(0);
});
