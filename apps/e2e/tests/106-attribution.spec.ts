import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Attribution": leads, sales and won deals by first or last touch, and why deals were lost.
test("Attribution report: first and last touch, grouping, CSV and lost reasons", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Attrib");
  const contact = async (name: string, fields: Record<string, string>) => {
    const [c] = await db<{ id: string }[]>`
      insert into contacts (agency_id, sub_account_id, first_name, custom_fields)
      values (${agencyId}, ${subAccountId}, ${name}, ${db.json(fields)}) returning id`;
    return c!.id;
  };
  const asha = await contact("Asha", { first_utm_source: "facebook", first_utm_campaign: "Summer", utm_source: "google", utm_campaign: "Brand" });
  const ravi = await contact("Ravi", { first_fbclid: "fb1" });
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Course', 69900) returning id`;
  for (const [contactId, amount] of [[asha, 69900], [ravi, 199900]] as const) {
    await db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Course', ${contactId}, ${amount}, 'INR', 'razorpay', ${`r-${Date.now()}-${amount}`}, 'paid', now())`;
  }
  const deal = (contactId: string, status: string, reason: string | null) => db`
    insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, status, lost_reason)
    select ${agencyId}, ${subAccountId}, p.id, s.id, ${contactId}, 'Deal', 1000, ${status}::opportunity_status, ${reason}
    from pipelines p join pipeline_stages s on s.pipeline_id = p.id where p.sub_account_id = ${subAccountId} order by s.position limit 1`;
  await deal(asha, "won", null);
  await deal(ravi, "lost", "Too expensive");

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.getByRole("navigation", { name: "Reports" }).getByRole("link", { name: "Attribution report" }).click();
  await expect(page).toHaveURL(/\/reporting\/attribution/);

  const row = (label: string) => page.locator(`[data-attribution-row="${label}"]`);
  // First touch: both came from Facebook (Ravi by his Meta click id).
  await expect(row("facebook")).toContainText("₹2,698.00");
  await expect(row("facebook").locator("td").nth(1)).toHaveText("2");
  await expect(row("google")).toHaveCount(0);

  await page.getByRole("link", { name: "Last touch" }).click();
  await expect(page).toHaveURL(/model=last/);
  await expect(row("google")).toContainText("₹699.00");
  await expect(row("facebook")).toContainText("₹1,999.00");

  await page.getByRole("link", { name: "Campaign", exact: true }).click();
  await expect(page).toHaveURL(/by=campaign/);
  await expect(row("Brand · google")).toBeVisible();

  const csv = await page.request.get(await page.getByRole("link", { name: "Download CSV" }).getAttribute("href").then((h) => h!));
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain('"Campaign","Leads","Sales","Revenue (INR)","Won deals","Won value"');
  expect(text).toContain('"Brand · google","1","1","699","1","1000"');

  await expect(page.locator("[data-deal-outcomes]")).toContainText("1Won");
  await expect(page.locator("[data-lost-reasons]")).toContainText("Too expensive");
});
