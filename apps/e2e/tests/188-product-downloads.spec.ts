import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("digital downloads: a product's file shows as a Download button once the buyer has paid", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Guides");

  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Replace keys" })).toBeVisible();

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Meal guide");
  await dialog.getByLabel("Price", { exact: true }).fill("499");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Meal guide'`;

  await page.getByRole("row").filter({ hasText: "Meal guide" }).getByRole("button", { name: "Download" }).click();
  dialog = page.getByRole("dialog");
  // Only https links are accepted.
  await dialog.getByLabel("File link").fill("ftp://files.example.test/guide.pdf");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/https/).first()).toBeVisible();
  await dialog.getByLabel("File link").fill("https://files.example.test/meal-guide.pdf");
  await dialog.getByLabel("Name shown to buyers").fill("the meal guide (PDF)");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const [saved] = await db`select download_url, download_name from products where id = ${product!.id}`;
  expect(saved).toMatchObject({ download_url: "https://files.example.test/meal-guide.pdf", download_name: "the meal guide (PDF)" });

  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  await buyer.getByLabel(/name/i).first().fill("Asha Pillai");
  await buyer.getByLabel(/email/i).first().fill(`${unique("dl")}@gmail.com`);
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  const download = buyer.locator("[data-downloads]").getByRole("link", { name: "Download the meal guide (PDF)" });
  await expect(download).toHaveAttribute("href", "https://files.example.test/meal-guide.pdf");
});
