import { expect, test } from "@playwright/test";
import { db, newWorkspace, tick, unique } from "./helpers";

// docs/FUNNELS.md "Order form section".
test("pages: an Order form section sells a product on the page itself", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "OrderForm");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Coaching call");
  await dialog.getByLabel("Price", { exact: true }).fill("750");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Coaching call'`;

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Coaching");
  await dialog.getByLabel("Web address").fill("coaching-order");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "One call, a clear plan", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });

  // Picked from the blank sections (the AI never adds it), then the product in its settings.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await expect(add.getByRole("combobox", { name: "Section type" }).locator("option", { hasText: "Order form" })).toHaveCount(0);
  await add.getByRole("button", { name: "Order form", exact: true }).click();
  await expect(section("Order form").getByText("Choose a product in this section's settings")).toBeVisible();
  await section("Order form").getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Order form settings" });
  await sheet.getByLabel("Product").selectOption({ label: "Coaching call" });
  await page.keyboard.press("Escape");
  // The editor shows the real checkout, but it can't be filled in there.
  const editorPanel = page.locator(`[data-checkout-panel="${product!.id}"]`);
  await expect(editorPanel).toBeVisible();
  await expect(editorPanel.getByText("Coaching call")).toBeVisible();

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect
    .poll(async () => {
      const [row] = await db`select content from pages where id = ${pageId}`;
      return (row!.content.sections as { type: string; productId?: string }[]).find((s) => s.type === "checkout")?.productId ?? null;
    })
    .toBe(product!.id);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // A visitor pays on the page, without going to a separate checkout page first.
  const buyer = await browser.newPage();
  await buyer.goto(`/p/${subAccountId}/coaching-order`);
  const order = buyer.locator("#order");
  await expect(order.getByRole("heading", { name: "Get instant access" })).toBeVisible();
  const email = `${unique("order")}@gmail.com`;
  await order.getByLabel(/name/i).first().fill("Ravi Menon");
  await order.getByLabel(/email/i).first().fill(email);
  await order.getByRole("button", { name: "Pay ₹750.00" }).click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect
    .poll(async () => (await db`select o.status from orders o join contacts c on c.id = o.contact_id where o.product_id = ${product!.id} and c.email = ${email}`).map((o) => o.status))
    .toEqual(["paid"]);

  // An archived product stops selling: the live page leaves the section out.
  await db`update products set status = 'archived' where id = ${product!.id}`;
  // The live page is an edge-cached copy (docs/FUNNELS.md "Speed"): the tick purges it after a change, as within a minute live.
  await tick();
  const later = await browser.newPage();
  await later.goto(`/p/${subAccountId}/coaching-order`);
  await expect(later.getByRole("heading", { name: "One call, a clear plan" })).toBeVisible();
  await expect(later.locator("#order")).toHaveCount(0);
});
