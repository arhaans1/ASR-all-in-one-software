import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("email product and coupon blocks: picking a product fills the card with its price and checkout link; a coupon shows its code; both are saved", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Products");
  const [account] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const [kit] = await db`insert into products (agency_id, sub_account_id, name, description, amount) values (${account!.agency_id}, ${subAccountId}, 'Whitening kit', 'At home, in a week.', 199900) returning id`;
  await page.goto(`/s/${subAccountId}/broadcasts/templates/new`);
  await page.getByLabel(/^Name/).fill("Diwali offer");
  const preview = page.frameLocator('iframe[title="Email preview"]');

  // Product: pick one of the account's products; the card gets its name, price, description and checkout link.
  await page.getByRole("button", { name: "Product", exact: true }).click();
  await page.getByLabel("Pick a product").selectOption({ label: "Whitening kit · ₹1,999.00" });
  await expect(page.getByLabel("Product name")).toHaveValue("Whitening kit");
  await expect(page.getByLabel("Product price")).toHaveValue("₹1,999.00");
  await expect(page.getByLabel("Product link")).toHaveValue(new RegExp(`/pay/${kit!.id}$`));
  await page.getByLabel("Product price").fill("₹1,499 (Diwali price)");
  await expect(preview.getByRole("heading", { name: "Whitening kit" })).toBeVisible();
  await expect(preview.getByText("₹1,499 (Diwali price)")).toBeVisible();
  await expect(preview.getByRole("link", { name: "Buy now" })).toHaveAttribute("href", new RegExp(`/pay/${kit!.id}$`));
  await expect(page.getByRole("button", { name: /^Remove block \d+ \(product\)$/ })).toBeVisible();

  // Coupon: until it has a code it isn't in the email.
  await page.getByRole("button", { name: "Coupon", exact: true }).click();
  await expect(page.getByText("Add the code. Until it has one, the coupon isn't in the email.")).toBeVisible();
  await page.getByLabel("Coupon code").fill("DIWALI20");
  await page.getByLabel("Coupon text").fill("20% off till Sunday.");
  await page.getByLabel("Coupon button label").fill("Shop now");
  await page.getByLabel("Coupon button link").fill("https://smile.example.com/shop");
  await expect(page.getByText("Add the code.")).toHaveCount(0);
  await expect(preview.getByText("DIWALI20")).toBeVisible();
  await expect(preview.getByRole("link", { name: "Shop now" })).toHaveAttribute("href", "https://smile.example.com/shop");

  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  const [row] = await db<{ design: { blocks: Record<string, unknown>[] } }[]>`select design from email_templates where sub_account_id = ${subAccountId} and name = 'Diwali offer'`;
  expect(row!.design.blocks.find((b) => b.type === "product")).toMatchObject({ productId: kit!.id, name: "Whitening kit", price: "₹1,499 (Diwali price)", description: "At home, in a week.", buttonLabel: "Buy now" });
  expect(row!.design.blocks.find((b) => b.type === "coupon")).toMatchObject({ code: "DIWALI20", text: "20% off till Sunday.", buttonLabel: "Shop now", url: "https://smile.example.com/shop" });
});
