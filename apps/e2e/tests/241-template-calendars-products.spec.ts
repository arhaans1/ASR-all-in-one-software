import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("templates bring the calendars and products their pages use, and the brand kit; the new account's page points at its own", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "TmplDeps");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;

  // The template account: a paid booking calendar, its product, a page that embeds both, and a brand kit.
  const [product] = await db`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Strategy call', 99900) returning id`;
  const [calendar] = await db`insert into calendars (agency_id, sub_account_id, name, product_id) values (${agencyId}, ${subAccountId}, 'Strategy call', ${product!.id}) returning id`;
  await db`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Not on any page')`;
  const content = { blocks: [{ type: "calendar", calendarId: calendar!.id }, { type: "checkout", productId: product!.id }] };
  await db`insert into pages (agency_id, sub_account_id, title, slug, content) values (${agencyId}, ${subAccountId}, 'Book a call', 'book-a-call', ${db.json(content)})`;
  await db`insert into brand_kits (agency_id, sub_account_id, colors, font, business_name) values (${agencyId}, ${subAccountId}, ${["#0f766e"]}, 'serif', 'Template Business')`;

  await page.goto(`/agency/${agencyId}/templates`);
  await page.getByRole("button", { name: "New template" }).first().click();
  const nt = page.getByRole("dialog");
  await expect(nt).toContainText("with the calendars and products they use");
  await nt.getByLabel("Name").fill("Booking starter");
  await nt.getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  const card = page.locator("div.rounded-xl").filter({ hasText: "Booking starter" }).last();
  await expect(card).toContainText("1 calendars");
  await expect(card).toContainText("1 products");
  await expect(card).toContainText("1 brand kit");

  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const na = page.getByRole("dialog");
  await na.getByLabel("Business name").fill("Copied Business");
  await na.getByLabel("Start from a template").selectOption({ label: "Booking starter" });
  await na.getByRole("button", { name: "Create" }).click();
  await page.waitForURL((url) => /\/s\/[0-9a-f-]{36}/.test(url.pathname) && !url.pathname.includes(subAccountId));
  const second = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const [cal] = await db`select id, product_id from calendars where sub_account_id = ${second}`;
  const [prod] = await db`select id from products where sub_account_id = ${second}`;
  expect(cal!.id).not.toBe(calendar!.id);
  expect(cal!.product_id).toBe(prod!.id);
  expect((await db`select content from pages where sub_account_id = ${second}`)[0]!.content).toEqual({
    blocks: [{ type: "calendar", calendarId: cal!.id }, { type: "checkout", productId: prod!.id }],
  });
  expect((await db`select colors, font, business_name from brand_kits where sub_account_id = ${second}`)[0]).toEqual({ colors: ["#0f766e"], font: "serif", business_name: null });

  // The new account's Calendars list shows its own copy.
  await page.goto(`/s/${second}/calendars`);
  await expect(page.getByText("Strategy call").first()).toBeVisible();
});
