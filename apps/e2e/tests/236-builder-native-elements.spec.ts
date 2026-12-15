import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Page builder" and "Create in place": the builder's own Calendar, Order form and Countdown elements,
// added from the library, a calendar and a product made in place from their settings, and all three on the live page.
test("page builder: Calendar, Order form and Countdown elements, made in place and live", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "BuilderNative");
  // Razorpay (the e2e stub) connected, so the order form can sell.
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  const connect = page.getByRole("dialog");
  await connect.getByLabel("Key id").fill("rzp_test_e2e123");
  await connect.getByLabel("Key secret").fill("e2e_test_secret");
  await connect.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();

  const [p] = await db<{ id: string }[]>`insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subAccountId}, 'Native', 'builder-native', ${db.json({
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "", description: "" },
    sections: [],
  })}) returning id`;
  const pageId = p!.id;
  const sectionOf = async (type: string) =>
    (await db<{ content: { sections: { type: string; calendarId?: string | null; productId?: string | null }[] } }[]>`select content from pages where id = ${pageId}`)[0]!.content.sections.find((s) => s.type === type);

  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const settings = page.getByRole("complementary", { name: "Settings" });
  // The rail's Add opens the element library (clicked again it closes, so only when it isn't open). A drawer's save
  // reloads the builder, which may remount it a moment later: check again until the library shows.
  const addTab = page.getByRole("navigation", { name: "Builder panels" }).getByRole("button", { name: "Add", exact: true });
  const openLibrary = () =>
    expect(async () => {
      if ((await addTab.getAttribute("aria-pressed")) !== "true") await addTab.click();
      await expect(page.locator('[data-element="countdown"]')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // Calendar: from the library, then Create new calendar in its settings.
  await page.locator('[data-element="calendar"]').click();
  await expect(canvas.locator('[data-node-type="booking"]')).toHaveCount(1);
  await canvas.locator('[data-node-type="booking"]').click({ position: { x: 8, y: 8 } });
  await settings.getByRole("button", { name: "Create new calendar" }).click();
  const calDrawer = page.getByRole("dialog", { name: "Create a new calendar" });
  await calDrawer.getByLabel("Name").fill("Builder call");
  await calDrawer.getByRole("button", { name: "Save calendar" }).click();
  await expect(calDrawer).toBeHidden({ timeout: 20_000 });
  const cal = await eventually(async () => (await db<{ id: string }[]>`select id from calendars where sub_account_id = ${subAccountId} and name = 'Builder call'`)[0], "the calendar");
  await eventually(async () => ((await sectionOf("booking"))?.calendarId === cal.id ? true : undefined), "the calendar in its element");
  // The builder reloads with it (the calendar comes from the server): only then go on, or the reload drops new edits.
  await expect(canvas.locator('[data-node-type="booking"]').getByText("Builder call").first()).toBeVisible({ timeout: 20_000 });

  // Order form: from the library, then Create new product in its settings.
  await openLibrary();
  await page.locator('[data-element="order-form"]').click();
  await expect(canvas.locator('[data-node-type="checkout"]')).toHaveCount(1);
  await canvas.locator('[data-node-type="checkout"]').click({ position: { x: 8, y: 8 } });
  await settings.getByRole("button", { name: "Create new product" }).click();
  const orderDrawer = page.getByRole("dialog", { name: "Order form" });
  await orderDrawer.getByLabel("Product name").fill("Builder masterclass");
  await orderDrawer.getByLabel(/^Price/).fill("499");
  await orderDrawer.getByRole("button", { name: "Save order form" }).click();
  await expect(orderDrawer).toBeHidden({ timeout: 20_000 });
  const product = await eventually(async () => (await db<{ id: string }[]>`select id from products where sub_account_id = ${subAccountId} and name = 'Builder masterclass'`)[0], "the product");
  await eventually(async () => ((await sectionOf("checkout"))?.productId === product.id ? true : undefined), "the product in its element");
  await expect(canvas.locator(`[data-checkout-panel="${product.id}"]`)).toBeVisible({ timeout: 20_000 });

  // Countdown: from the library (three days from now by default).
  await openLibrary();
  await page.locator('[data-element="countdown"]').click();
  await expect(canvas.locator('[data-node-type="countdown"]')).toHaveCount(1);
  await eventually(async () => ((await sectionOf("countdown")) ? true : undefined), "the countdown saved");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // The live page: the calendar, the order form and the countdown, and no editor code.
  const visitor = await browser.newPage();
  const res = await visitor.goto(`/p/${subAccountId}/builder-native`);
  expect(await res!.text()).not.toContain("data-node-id");
  await expect(visitor.locator("[data-booking-widget]")).toBeVisible();
  await expect(visitor.locator(`[data-checkout-panel="${product.id}"]`)).toBeVisible();
  await expect(visitor.locator(`[data-checkout-panel="${product.id}"]`).getByText("Builder masterclass")).toBeVisible();
  await expect(visitor.getByRole("timer")).toBeVisible();
  await visitor.close();
});
