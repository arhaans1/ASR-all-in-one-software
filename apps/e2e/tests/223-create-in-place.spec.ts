import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/FUNNELS.md "Create in place": a button's "When clicked → Open a pop-up form → Create new form" makes the form,
// adds it to the page as a pop-up and points the button at it, without leaving the editor; the form sends people to
// the funnel's next step.
test("pages: a pop-up form made from a button's settings opens on the live page and goes to the next step", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "InPlace");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelId = /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();

  // The opt-in page: one call-to-action section and no pop-up yet.
  const [step] = await db`select page_id from funnel_steps where funnel_id = ${funnelId} order by position limit 1`;
  const pageId = step!.page_id as string;
  await db`update pages set content = jsonb_set(content - 'popup' - 'popups', '{sections}', ${db.json([{ id: "c1", type: "cta", heading: "Join the list", subheading: null, ctaLabel: "Join now", ctaHref: "#contact" }])}::jsonb) where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}`);

  const section = page.locator("div.group\\/section").filter({ has: page.getByRole("heading", { name: "Join the list" }) });
  await section.getByRole("button", { name: "Links, images & items" }).click();
  const settings = page.getByRole("dialog", { name: /settings/ });
  await settings.getByLabel("Button link: when clicked").selectOption("popup");
  await settings.getByRole("button", { name: "Create new form" }).click();
  const drawer = page.getByRole("dialog", { name: "New pop-up form" });
  await drawer.getByLabel("Form name").fill("Guide pop-up");
  await expect(drawer.getByText(/Go to the next step of/)).toBeVisible();
  await drawer.getByRole("button", { name: "Save form" }).click();
  await expect(drawer).toBeHidden({ timeout: 20_000 });

  // Saved: the form exists, the page has it as its pop-up and the button opens it.
  const form = await eventually(async () => (await db`select id, settings from forms where sub_account_id = ${subAccountId} and name = 'Guide pop-up'`)[0], "the form");
  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const c = row!.content as { popup?: { formId?: string }; sections: { ctaHref?: string }[] };
    return c.popup?.formId === form.id && c.sections[0]?.ctaHref === "#popup" ? c : undefined;
  }, "the pop-up on the page");
  expect(saved.sections).toHaveLength(1);
  expect(String((form.settings as { redirectUrl?: string }).redirectUrl ?? "")).toMatch(/free-guide-thank-you/);

  // The funnel's pages are live already: put the change live.
  await page.getByRole("button", { name: "Update live page" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
  const [live] = await db`select slug from pages where id = ${pageId}`;

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/${live!.slug}`);
  await visitor.getByRole("button", { name: "Join now" }).click();
  const popup = visitor.getByRole("dialog");
  await expect(popup).toBeVisible();
  await popup.getByRole("textbox", { name: /Full name/ }).fill("Asha Rao");
  await popup.getByRole("textbox", { name: /Email/ }).fill(`${unique("inplace")}@gmail.com`);
  await popup.getByRole("textbox", { name: /WhatsApp number/ }).fill("98337 78712");
  await popup.getByRole("button", { name: "Continue" }).click();
  await visitor.waitForURL(/free-guide-thank-you/);
});

// The booking calendar and order form sections' "Create new …": the calendar and the product are made and put in the
// section the drawer was opened from.
test("pages: a calendar and a ₹9 product made from their sections' settings", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "InPlaceCal");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Book");
  await create.getByLabel("Web address").fill("book-in-place");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([
    { id: "b1", type: "booking", heading: "Book a time", subheading: null, calendarId: null },
    { id: "k1", type: "checkout", heading: "Get instant access", subheading: null, productId: null },
  ])}::jsonb) where id = ${pageId}`;
  await page.reload();
  const section = (heading: string) => page.locator("div.group\\/section").filter({ has: page.getByRole("heading", { name: heading }) });

  await section("Book a time").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: /settings/ }).getByRole("button", { name: "Create new calendar" }).click();
  const cal = page.getByRole("dialog", { name: "Create a new calendar" });
  await cal.getByLabel("Name").fill("Discovery call");
  await cal.getByLabel("Length").selectOption("30");
  await cal.getByRole("button", { name: "Save calendar" }).click();
  await expect(cal).toBeHidden({ timeout: 20_000 });
  const calendar = await eventually(async () => (await db`select id, duration_minutes from calendars where sub_account_id = ${subAccountId} and name = 'Discovery call'`)[0], "the calendar");
  expect(calendar.duration_minutes).toBe(30);
  await eventually(async () => {
    const [row] = await db`select content -> 'sections' -> 0 ->> 'calendarId' as c from pages where id = ${pageId}`;
    return row?.c === calendar.id ? true : undefined;
  }, "the calendar in its section");
  // The editor reloads with the calendar in the section (the drawer's settings sheet closes with it).
  await expect(section("Book a time").getByText("Discovery call")).toBeVisible({ timeout: 20_000 });
  if (await page.getByRole("dialog", { name: /settings/ }).isVisible()) await page.keyboard.press("Escape");

  await section("Get instant access").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: /settings/ }).getByRole("button", { name: "Create new product" }).click();
  const order = page.getByRole("dialog", { name: "Order form" });
  await order.getByLabel("Product name").fill("Test product");
  await order.getByLabel("Price (₹)").fill("9");
  await order.getByRole("button", { name: "Save order form" }).click();
  await expect(order).toBeHidden({ timeout: 20_000 });
  const product = await eventually(async () => (await db`select id, amount from products where sub_account_id = ${subAccountId} and name = 'Test product'`)[0], "the product");
  expect(Number(product.amount)).toBe(900);
  const [row] = await db`select content -> 'sections' as s from pages where id = ${pageId}`;
  const sections = row!.s as { type: string; productId?: string }[];
  expect(sections.map((s) => s.type)).toEqual(["booking", "checkout"]);
  expect(sections[1]!.productId).toBe(product.id);

  // With one chosen, a link opens it: the calendar to edit, the product's checkout.
  await expect(section("Book a time").getByText("Discovery call")).toBeVisible({ timeout: 20_000 });
  if (await page.getByRole("dialog", { name: /settings/ }).isVisible()) await page.keyboard.press("Escape");
  await section("Book a time").getByRole("button", { name: "Links, images & items" }).click();
  await expect(page.getByRole("dialog", { name: /settings/ }).getByRole("link", { name: "Edit calendar" })).toHaveAttribute("href", `/s/${subAccountId}/calendars/${calendar.id}`);
  await page.keyboard.press("Escape");
  await section("Get instant access").getByRole("button", { name: "Links, images & items" }).click();
  await expect(page.getByRole("dialog", { name: /settings/ }).getByRole("link", { name: "See checkout" })).toHaveAttribute("href", `/pay/${product.id}`);
});
