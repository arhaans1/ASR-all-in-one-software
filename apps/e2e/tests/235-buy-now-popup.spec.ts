import { expect, test, type Page } from "@playwright/test";
import { gatewayWindows, inWindow, lastWindow } from "./gateway-windows";
import { db, newWorkspace, unique } from "./helpers";

/** Razorpay (the e2e stub) connected, and a one-time product. */
async function sellable(page: Page, subAccountId: string, name: string, price: string) {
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
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Price", { exact: true }).fill(price);
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db<{ id: string }[]>`select id from products where sub_account_id = ${subAccountId} and name = ${name}`;
  return product!.id;
}

// docs/FUNNELS.md "Pop-ups": a "Buy now" pop-up shows a product's order form. Added in the editor's Pop-ups, opened by
// a button on the live page, and a buyer pays from it.
test("pages: a Buy now pop-up shows an order form, and a buyer pays from it", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BuyPopup");
  const productId = await sellable(page, subAccountId, "Coaching call", "750");
  const [p] = await db<{ id: string }[]>`insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subAccountId}, 'Coaching', 'coaching-popup', ${db.json({
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "", description: "" },
    sections: [{ id: "c1", type: "cta", heading: "One call, a clear plan", subheading: null, ctaLabel: "Buy my call", ctaHref: "" }],
  })}) returning id`;
  const pageId = p!.id;

  // The editor's Pop-ups: "Buy now" with the product.
  await page.goto(`/s/${subAccountId}/pages/${pageId}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  const dialog = page.getByRole("dialog", { name: "Pop-ups" });
  await dialog.getByLabel("Pop-up with an order form").selectOption(productId);
  await expect(dialog.locator("[data-popup-card]").first()).toContainText("Order form: Coaching call");
  await expect(dialog.getByLabel("Product", { exact: true })).toHaveValue(productId);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const [saved] = await db<{ popups: { id: string; productId: string }[] }[]>`select content -> 'popups' as popups from pages where id = ${pageId}`;
  expect(saved!.popups).toEqual([expect.objectContaining({ productId, formId: null })]);
  const popupId = saved!.popups[0]!.id;
  await db`update pages set content = jsonb_set(content, '{sections,0,ctaHref}', ${db.json(`#popup:${popupId}`)}::jsonb) where id = ${pageId}`;
  await page.reload();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();

  // The live page: the button opens the order form in a pop-up, and the buyer pays.
  const buyer = await browser.newPage();
  await gatewayWindows(buyer);
  await buyer.goto(`/p/${subAccountId}/coaching-popup`);
  await buyer.getByText("Buy my call").click();
  const popup = buyer.getByRole("dialog", { name: "Coaching call" });
  await expect(popup.locator(`[data-checkout-panel="${productId}"]`)).toBeVisible();
  const email = `${unique("buy")}@gmail.com`;
  await popup.getByLabel(/name/i).first().fill("Ravi Menon");
  await popup.getByLabel(/email/i).first().fill(email);
  await popup.getByRole("button", { name: "Pay ₹750.00" }).click();
  // Razorpay's window opens over our pop-up. Closed: the pop-up is still there, filled in, to try again.
  expect((await lastWindow(buyer)).options).toMatchObject({ amount: 75_000, prefill: { name: "Ravi Menon", email } });
  await inWindow(buyer, "Close").click();
  await expect(popup.locator("[data-pay-notice]")).toContainText("You closed the payment window");
  await expect(popup.getByLabel(/email/i).first()).toHaveValue(email);
  await popup.getByRole("button", { name: "Pay ₹750.00" }).click();
  await inWindow(buyer, "Pay").click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect
    .poll(async () => (await db`select o.status from orders o join contacts c on c.id = o.contact_id where o.product_id = ${productId} and c.email = ${email}`).map((o) => o.status))
    .toEqual(["paid"]);
  await buyer.close();
});

// A button's "When clicked → Open a pop-up → Buy now": a product's order form in a pop-up that button opens, without
// leaving the editor.
test("pages: a button's When clicked opens a Buy now pop-up with a product's order form", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BuyButton");
  const productId = await sellable(page, subAccountId, "Masterclass", "699");
  const [p] = await db<{ id: string }[]>`insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subAccountId}, 'Offer', 'offer', ${db.json({
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "", description: "" },
    sections: [
      { id: "c1", type: "cta", heading: "Join the masterclass", subheading: null, ctaLabel: "Join now", ctaHref: "" },
      { id: "c2", type: "cta", heading: "Questions", subheading: null, ctaLabel: "Ask", ctaHref: "" },
    ],
  })}) returning id`;
  const pageId = p!.id;
  const content = async () => (await db<{ content: { sections: { id: string; ctaHref: string }[]; popups?: { id: string; productId?: string }[] } }[]>`select content from pages where id = ${pageId}`)[0]!.content;
  const hrefOf = async (id: string) => (await content()).sections.find((s) => s.id === id)?.ctaHref;

  await page.goto(`/s/${subAccountId}/pages/${pageId}`);
  const section = page.locator("div.group\\/section").filter({ has: page.getByRole("heading", { name: "Join the masterclass" }) });
  await section.getByRole("button", { name: "Links, images & items" }).click();
  const settings = page.getByRole("dialog", { name: /settings/ });
  await settings.getByLabel("Button link: when clicked").selectOption("popup");
  await settings.getByRole("button", { name: "Buy now: order form" }).click();
  const drawer = page.getByRole("dialog", { name: "Buy now pop-up" });
  await drawer.getByRole("radio", { name: "A product I have" }).check();
  await drawer.getByLabel("Product", { exact: true }).selectOption(productId);
  await drawer.getByRole("button", { name: "Save order form" }).click();
  await expect(drawer).toBeHidden({ timeout: 20_000 });
  await expect.poll(async () => (await content()).popups?.find((x) => x.productId === productId)?.id ?? null).not.toBeNull();
  const made = (await content()).popups!.find((x) => x.productId === productId)!;
  expect(await hrefOf("c1")).toBe(`#popup:${made.id}`);
  expect(await hrefOf("c2")).toBe("");

  // Archived, the product can't be sold: the Pop-ups panel says the pop-up won't open.
  await db`update products set status = 'archived' where id = ${productId}`;
  await page.reload();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  await expect(page.getByRole("dialog", { name: "Pop-ups" }).locator("[data-popup-problem]")).toContainText("archived");
});
