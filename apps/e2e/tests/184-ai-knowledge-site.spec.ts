import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Fill from a website": in AI replies, the business details can be filled from the website with
// the account's own AI key; what's typed stays until then.
test("AI replies: Fill from website needs the account's AI key and keeps the details typed", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "AiKnowledge");
  await page.goto(`/s/${subAccountId}/conversations/channels`);
  await page.getByRole("button", { name: "Set up AI replies" }).click();
  const dialog = page.getByRole("dialog", { name: "AI replies" });
  const details = dialog.getByLabel("Business details");
  await details.fill("Parking behind the clinic.");
  const fill = dialog.getByRole("button", { name: "Fill from website" });
  await expect(fill).toBeDisabled();
  await dialog.getByLabel("Your website's address").fill("smiledental.example");
  await fill.click();
  await expect(page.getByText("Add your AI key first")).toBeVisible();
  await expect(details).toHaveValue("Parking behind the clinic.");

  // The typed details are saved with the form as before.
  await dialog.getByLabel("Instructions").fill("Help people book a check-up.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Set up AI replies" }).click();
  await expect(page.getByRole("dialog", { name: "AI replies" }).getByLabel("Business details")).toHaveValue("Parking behind the clinic.");
});
