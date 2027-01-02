import { expect, test, type Browser, type Page } from "@playwright/test";
import { gatewayWindows, inWindow, lastWindow } from "./gateway-windows";
import { db, newWorkspace, unique } from "./helpers";

/** Buys a product on its checkout page and pays in Razorpay's window (a stand-in). */
async function buy(browser: Browser, productId: string, name: string, email: string, phone: string) {
  const buyer = await (await browser.newContext()).newPage();
  await gatewayWindows(buyer);
  await buyer.goto(`/pay/${productId}`);
  await buyer.getByLabel("Your name").fill(name);
  await buyer.getByLabel("Email").fill(email);
  await buyer.getByLabel("Phone").fill(phone);
  await buyer.getByRole("button", { name: /^Pay/ }).click();
  await payOnRazorpay(buyer, 200_000);
  return buyer;
}

async function payOnRazorpay(buyer: Page, amount: number) {
  expect((await lastWindow(buyer)).options).toMatchObject({ amount, currency: "INR", prefill: { contact: "+919845044441" } });
  await inWindow(buyer, "Pay").click();
}

test("Upsell and downsell: after paying, the upsell; no thanks shows the downsell; yes opens a filled-in checkout; then the thank-you page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Offers");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e789");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  for (const [name, price] of [["Glow course", "2000"], ["VIP recordings", "999"], ["Replay", "299"]] as const) {
    await page.getByRole("button", { name: "New product" }).first().click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Price", { exact: true }).fill(price);
    await dialog.getByRole("button", { name: "Create product" }).click();
    await expect(dialog).toBeHidden();
  }
  const ids = Object.fromEntries((await db<{ id: string; name: string }[]>`select id, name from products where sub_account_id = ${subAccountId}`).map((p) => [p.name, p.id]));

  const courseRow = page.getByRole("row").filter({ hasText: "Glow course" });
  await courseRow.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Upsell" }).click();
  dialog = page.getByRole("dialog");
  // The product itself isn't offered after itself.
  await expect(dialog.getByLabel("Upsell").locator("option")).toHaveText(["No upsell", "Replay (₹299.00)", "VIP recordings (₹999.00)"]);
  await dialog.getByLabel("Upsell").selectOption(ids["VIP recordings"]!);
  await dialog.getByLabel("Headline").first().fill("Wait! Get the VIP recordings for ₹999");
  await dialog.getByLabel("Downsell (if they say no)").selectOption(ids["Replay"]!);
  await dialog.getByLabel("Headline").last().fill("Not ready for VIP? Get the replay for ₹299");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(courseRow.getByText("Upsell: VIP recordings, downsell: Replay")).toBeVisible();

  // Buyer 1: no thanks to the upsell, yes to the downsell.
  const email1 = `${unique("meera")}@gmail.com`;
  const b1 = await buy(browser, ids["Glow course"]!, "Meera Rao", email1, "98450 44441");
  await b1.waitForURL(/\/pay\/offer\//);
  await expect(b1.getByText("Your payment for Glow course went through")).toBeVisible();
  await expect(b1.getByText("Special offer")).toBeVisible();
  await expect(b1.getByRole("heading", { name: "Wait! Get the VIP recordings for ₹999" })).toBeVisible();
  await b1.getByRole("link", { name: "No thanks, I'll skip this" }).click();
  await expect(b1.getByText("One last offer")).toBeVisible();
  await expect(b1.getByRole("heading", { name: "Not ready for VIP? Get the replay for ₹299" })).toBeVisible();
  const downsellUrl = b1.url();
  await b1.getByRole("button", { name: "Yes, add it for ₹299.00" }).click();
  await payOnRazorpay(b1, 29_900);
  await b1.waitForURL(/\/pay\/return/);
  await expect(b1.getByText(/thank|payment received|paid/i).first()).toBeVisible();
  // Back on the offer after paying: straight on to the thank-you page, no second charge.
  await b1.goto(downsellUrl);
  await expect(b1).toHaveURL(/\/pay\/return\?order=.*offers=done/);

  const orders1 = await db<{ product_name: string; status: string; amount: number; parent: string | null }[]>`
    select o.product_name, o.status, o.amount, o.parent_order_id as parent from orders o join contacts c on c.id = o.contact_id
    where o.sub_account_id = ${subAccountId} and c.email = ${email1} order by o.created_at`;
  expect(orders1.map((o) => [o.product_name, o.status, o.amount])).toEqual([["Glow course", "paid", 200000], ["Replay", "paid", 29900]]);

  // Buyer 2 (same phone, another email): yes to the upsell, then the thank-you page (no downsell).
  const email2 = `${unique("ravi")}@gmail.com`;
  const b2 = await buy(browser, ids["Glow course"]!, "Ravi Shah", email2, "98450 44441");
  await b2.waitForURL(/\/pay\/offer\//);
  const upsellUrl = b2.url();
  await b2.getByRole("button", { name: "Yes, add it for ₹999.00" }).click();
  await payOnRazorpay(b2, 99_900);
  await b2.waitForURL(/\/pay\/return/);
  await expect(b2).not.toHaveURL(/\/pay\/offer\//);
  // One number is one contact (docs/CONTACTS.md): the purchase goes to Meera's, who keeps her name and sign-in email; the new email is kept beside it.
  const people = await db<{ id: string; first_name: string; email: string }[]>`select id, first_name, email from contacts where sub_account_id = ${subAccountId} order by created_at`;
  expect(people.map((p) => [p.first_name, p.email])).toEqual([["Meera", email1]]);
  expect((await db<{ email: string }[]>`select email from contact_emails where contact_id = ${people[0]!.id}`).map((e) => e.email)).toEqual([email2]);
  const orders2 = await db<{ product_name: string; status: string }[]>`select product_name, status from orders where contact_id = ${people[0]!.id} order by created_at offset 2`;
  expect(orders2.map((o) => [o.product_name, o.status])).toEqual([["Glow course", "paid"], ["VIP recordings", "paid"]]);

  // An offer link someone edited doesn't open.
  const tampered = upsellUrl.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
  const res = await b2.goto(tampered);
  expect(res!.status()).toBe(404);

  // The orders list shows every sale.
  await page.goto(`/s/${subAccountId}/payments`);
  for (const text of ["Replay", "VIP recordings"]) await expect(page.getByRole("row").filter({ hasText: text }).first()).toBeVisible();
});
