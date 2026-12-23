import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/FUNNELS.md "Sales": the funnel's Sales tab lists its orders, the ad each buyer came from, totals and a CSV.
test("funnel sales: orders with buyer, upsell and the ad they came from", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "FSales");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Paid guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelId = page.url().match(/funnels\/([0-9a-f-]{36})/)![1]!;

  // With no orders yet, Export CSV is still there and gives just the header row.
  await page.goto(`/s/${subAccountId}/funnels/${funnelId}?tab=sales&days=30`);
  await expect(page.locator("[data-funnel-orders]")).toContainText("No orders in these dates (Last 30 days)");
  const exportLink = page.locator("[data-funnel-orders]").getByRole("link", { name: "Export CSV" });
  await expect(exportLink).toHaveAttribute("href", `/s/${subAccountId}/funnels/${funnelId}/sales/export?range=30d`);
  const empty = await (await page.request.get(`/s/${subAccountId}/funnels/${funnelId}/sales/export?days=30`)).text();
  expect(empty.trim().split("\n")).toHaveLength(1);
  expect(empty).toContain("Paid at,Buyer,Email");

  // The funnel sells a product; a buyer from a Meta ad pays, then takes an upsell. Another product's order isn't the funnel's.
  const [course] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Guide course', 69900) returning id`;
  const [other] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Other thing', 9900) returning id`;
  await db`update funnels set assets = coalesce(assets, '{}'::jsonb) || ${db.json({ productId: course!.id })} where id = ${funnelId}`;
  const email = `${unique("buyer")}@gmail.com`;
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Kavya', 'Raman', ${email}) returning id`;
  const order = async (productId: string, name: string, amount: number, extra: { parent?: string; tracking?: Record<string, string> } = {}) => {
    const [o] = await db<{ id: string }[]>`insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status, paid_at, contact_id, customer, tracking, parent_order_id, offer_step)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${productId}, ${name}, ${amount}, 'INR', 'razorpay', ${unique("pay")}, 'paid', now(), ${contact!.id}, ${db.json({ name: "Kavya Raman", email })},
        ${db.json(extra.tracking ?? {})}, ${extra.parent ?? null}, ${extra.parent ? "upsell" : null}) returning id`;
    return o!.id;
  };
  const first = await order(course!.id, "Guide course", 69900, { tracking: { utm_source: "facebook", utm_campaign: "Diwali leads", utm_ad: "Reel 3" } });
  await order(other!.id, "Coaching add-on", 29900, { parent: first });
  await order(other!.id, "Other thing", 9900);

  await page.goto(`/s/${subAccountId}/funnels/${funnelId}?tab=sales&days=7`);
  const card = page.locator("[data-funnel-orders]");
  await expect(card.locator("tr[data-order]")).toHaveCount(2);
  await expect(card.locator("[data-funnel-orders-totals]")).toContainText("Orders 2");
  await expect(card.locator("[data-funnel-orders-totals]")).toContainText("₹998");
  const row = card.locator(`tr[data-order="${first}"]`);
  await expect(row).toContainText("Kavya Raman");
  await expect(row).toContainText("Guide course");
  await expect(row).toContainText("Diwali leads");
  await expect(row).toContainText("Reel 3");
  await expect(card.getByText("Upsell", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "Kavya Raman" })).toHaveAttribute("href", `/s/${subAccountId}/contacts/${contact!.id}`);

  const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("funnel-sales-7d.csv");
  const { readFile } = await import("node:fs/promises");
  const text = await readFile((await download.path())!, "utf8");
  expect(text).toContain("Paid at,Buyer,Email");
  expect(text).toContain("Diwali leads");
  expect(text).not.toContain("Other thing");
});
