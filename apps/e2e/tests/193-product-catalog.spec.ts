import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Product catalog section".
test("pages: a Product catalog section lists products with prices; Buy opens each one's checkout", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Catalog");

  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Replace keys" })).toBeVisible();

  for (const [name, price] of [
    ["Yoga basics", "499"],
    ["Meditation course", "1299"],
  ]) {
    await page.getByRole("button", { name: "New product" }).first().click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name!);
    await dialog.getByLabel("Price", { exact: true }).fill(price!);
    await dialog.getByRole("button", { name: "Create product" }).click();
    await expect(dialog).toBeHidden();
  }
  const products = await db`select id, name from products where sub_account_id = ${subAccountId} order by name`;
  const meditation = products.find((p) => p.name === "Meditation course")!;
  const yoga = products.find((p) => p.name === "Yoga basics")!;
  await db`update products set description = 'Ten short sessions to calm the mind.' where id = ${meditation.id}`;

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Shop");
  await dialog.getByLabel("Web address").fill("shop-catalog");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Our studio", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });

  // Added from the blank sections (the AI never adds it); products are picked in its settings.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await add.getByRole("button", { name: "Product catalog", exact: true }).click();
  await expect(section("Product catalog").getByText("Choose a product for item 1")).toBeVisible();
  await section("Product catalog").getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Product catalog settings" });
  await sheet.getByLabel("Product", { exact: true }).selectOption({ label: "Yoga basics" });
  await sheet.getByRole("button", { name: "Add product" }).click();
  await sheet.locator("#products-item-1").selectOption({ label: "Meditation course" });
  // Meditation first.
  await sheet.getByRole("button", { name: "Move up" }).nth(1).click();
  await sheet.getByLabel("Button text").fill("Enrol now");
  await page.keyboard.press("Escape");
  await expect(section("Product catalog").locator("[data-product]")).toHaveCount(2);

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect
    .poll(async () => {
      const [row] = await db`select content from pages where id = ${pageId}`;
      const s = (row!.content.sections as { type: string; buttonLabel?: string; items?: { productId: string | null }[] }[]).find((x) => x.type === "products");
      return [s?.buttonLabel ?? null, s?.items?.map((it) => it.productId) ?? []];
    })
    .toEqual(["Enrol now", [meditation.id, yoga.id]]);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // Visitors see both, in order, with prices; Buy goes to that product's checkout.
  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/shop-catalog`);
  const cards = visitor.locator("[data-product]");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("Meditation course");
  await expect(cards.nth(0)).toContainText("Ten short sessions to calm the mind.");
  await expect(cards.nth(0)).toContainText("₹1,299");
  await expect(cards.nth(1)).toContainText("₹499");
  await cards.nth(1).getByRole("link", { name: "Enrol now" }).click();
  await visitor.waitForURL(new RegExp(`/pay/${yoga.id}`));
  await expect(visitor.getByText("Yoga basics").first()).toBeVisible();

  // An archived product is left out; with none left the section goes too.
  await db`update products set status = 'archived' where id = ${yoga.id}`;
  await visitor.goto(`/p/${subAccountId}/shop-catalog`);
  await expect(cards).toHaveCount(1);
  await db`update products set status = 'archived' where id = ${meditation.id}`;
  await visitor.goto(`/p/${subAccountId}/shop-catalog`);
  await expect(visitor.getByRole("heading", { name: "Our studio" })).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Shop" })).toHaveCount(0);
});
