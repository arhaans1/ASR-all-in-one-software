import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("document settings: bank details, a number series per type (GST invoice numbers within 16 characters), and new documents numbered from them", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Numbers");
  const settings = `/s/${subAccountId}/payments/documents/settings`;
  await page.goto(settings);

  // Bank details: an IFSC is checked (and kept in capitals).
  await page.getByLabel("Account name").fill("Smile Care Clinic");
  await page.getByLabel("Account number").fill("50100012345678");
  await page.getByLabel("IFSC").fill("hdfc000123");
  await page.getByLabel("Bank", { exact: true }).fill("HDFC Bank");
  await page.getByLabel(/^UPI ID/).fill("smilecare@okhdfc");
  const save = page.getByRole("button", { name: "Save settings" });
  await save.click();
  await expect(page.getByText("An IFSC looks like HDFC0001234")).toBeVisible();
  await page.getByLabel("IFSC").fill("hdfc0001234");

  // Each series' fields say which series they are. A GST invoice number longer than 16 characters is refused.
  await page.getByLabel("GST invoices prefix", { exact: true }).fill("SMC/26-27/");
  await page.getByLabel("GST invoices: next number", { exact: true }).fill("1000000");
  await page.getByLabel("Minimum digits").selectOption("6");
  await page.getByLabel("Proposals prefix").fill("PROP/");
  await page.getByLabel("Proposals: next number").fill("7");
  await save.click();
  await expect(page.getByText("GST invoice numbers can have up to 16 characters, and the next one (SMC/26-27/1000000) would have 17. Shorten the GST invoice prefix or the minimum digits.")).toBeVisible();
  await page.getByLabel("GST invoices: next number", { exact: true }).fill("51");
  await save.click();
  await expect(page.getByText("Settings saved.")).toBeVisible();

  await page.goto(settings);
  await expect(page.getByLabel("IFSC")).toHaveValue("HDFC0001234");
  await expect(page.getByLabel("Next gst invoices number", { exact: true })).toHaveText("SMC/26-27/000051");
  await expect(page.getByLabel("Next proposals number")).toHaveText("PROP/000007");
  await expect(page.getByLabel("Next non-gst invoices number")).toHaveText("BILL-000001");

  // A new GST invoice takes the next number; one typed by hand must fit GST's format.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("invoice");
  await nd.getByLabel("Title").fill("Aligners, first stage");
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByLabel("Number")).toHaveValue("SMC/26-27/000051");
  await page.getByLabel("Number").fill("SMILECARE-2026-0051");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("A GST invoice number can have up to 16 characters: letters, numbers, - and /.")).toBeVisible();
  await page.getByLabel("Number").fill("SC/2026-27/51");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db<{ number: string }[]>`select number from billing_documents where id = ${id}`)[0]!.number).toBe("SC/2026-27/51");
});
