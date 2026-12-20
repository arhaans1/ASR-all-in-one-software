import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Meta Ads drill-down (docs/META_ADS.md "Drill-down" and "Creatives"): campaigns → ad sets → ads from the stored daily
// insights, with the CRM's leads and sales from each ad, status badges, search, Active / All, and the Creatives
// leaderboard; on the client's page and in the agency view.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

test("Meta Ads drill-down: campaigns, ad sets, ads and creatives with CRM results", async ({ page }) => {
  test.setTimeout(120_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Drill");
  await db`insert into meta_ad_accounts (agency_id, sub_account_id, ad_account_id, account_name, source, currency)
    values (${agencyId}, ${subAccountId}, 'act_31415926', 'Clinic ads', 'agency', 'INR')`;
  const row = (campaign: string, campaignName: string, adset: string, adsetName: string, ad: string, adName: string, spend: number, video: boolean) => db`
    insert into meta_daily_insights (agency_id, sub_account_id, ad_account_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, currency,
      spend, impressions, reach, clicks, inline_link_clicks, outbound_clicks, unique_outbound_clicks, meta_leads,
      video_3s_plays, video_p25_watched, video_p50_watched, video_p75_watched, video_p100_watched, video_thruplay)
    values (${agencyId}, ${subAccountId}, 'act_31415926', current_date - 1, ${campaign}, ${campaignName}, ${adset}, ${adsetName}, ${ad}, ${adName}, 'INR',
      ${spend}, 1000, 800, 20, 12, 10, 8, 2, ${video ? 300 : 0}, ${video ? 150 : 0}, ${video ? 90 : 0}, ${video ? 60 : 0}, ${video ? 30 : 0}, ${video ? 45 : 0})`;
  await row("7001", "Lead gen", "8001", "India 25-45", "9001", "Reel testimonial", 400, true);
  await row("7001", "Lead gen", "8002", "Retargeting", "9002", "Static offer", 100, false);
  await row("7002", "Old promo", "8003", "Broad", "9003", "Old banner", 50, false);
  await db`insert into meta_ad_creatives (agency_id, sub_account_id, ad_account_id, ad_id, ad_name, campaign_id, adset_id, effective_status, creative_id, body, title, object_type, video_id)
    values (${agencyId}, ${subAccountId}, 'act_31415926', '9001', 'Reel testimonial', '7001', '8001', 'ACTIVE', '555', 'Hear from our patients', 'Free consult', 'VIDEO', '42'),
           (${agencyId}, ${subAccountId}, 'act_31415926', '9002', 'Static offer', '7001', '8002', 'PAUSED', '556', null, null, 'SHARE', null),
           (${agencyId}, ${subAccountId}, 'act_31415926', '9003', 'Old banner', '7002', '8003', 'CAMPAIGN_PAUSED', '557', null, null, 'SHARE', null)`;
  // Two leads from the reel by its ids; one sale of ₹2,000.
  const lead = async (name: string) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, custom_fields)
      values (${agencyId}, ${subAccountId}, ${name}, ${JSON.stringify({ utm_source: "facebook", utm_id: "7001", utm_adset_id: "8001", utm_ad_id: "9001" })}::text::jsonb) returning id`;
    return c!.id;
  };
  const asha = await lead("Asha");
  await lead("Bala");
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Consult', 200000) returning id`;
  await db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at, tracking)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Consult', ${asha}, 200000, 'INR', 'razorpay', ${`r-${Date.now()}`}, 'paid', now(), '{}')`;

  const base = `/s/${subAccountId}/meta-ads`;
  await page.goto(`${base}?range=maximum&level=campaign`);
  const views = page.getByRole("navigation", { name: "Meta Ads views" });
  await expect(views.getByRole("link", { name: "Campaigns" })).toHaveAttribute("aria-current", "page");
  const table = page.locator("[data-breakdown-table=campaign]");
  const leadGen = table.locator("[data-breakdown-row='7001']");
  await expect(leadGen).toContainText("Lead gen");
  await expect(leadGen).toContainText("Active");
  await expect(leadGen.locator("[data-label='Spend']")).toHaveText("₹500.00");
  await expect(leadGen.locator("[data-label='CRM leads']")).toHaveText("2");
  await expect(leadGen.locator("[data-label='Revenue']")).toHaveText("₹2,000");
  await expect(leadGen.locator("[data-label='CPL']")).toHaveText("₹250.00");
  await expect(leadGen.locator("[data-label='True ROAS']")).toHaveText("4.00x");
  await expect(table.locator("[data-breakdown-row='7002']")).toContainText("Paused");
  await shot(page, "campaigns");

  // Active only hides the paused campaign.
  await page.locator("[data-breakdown-filters]").getByRole("link", { name: "Active" }).click();
  await expect(table.locator("[data-breakdown-row='7002']")).toHaveCount(0);
  await page.locator("[data-breakdown-filters]").getByRole("link", { name: "All" }).click();
  await expect(table.locator("[data-breakdown-row='7002']")).toHaveCount(1);

  // Drill: campaign → ad sets → ads, with breadcrumbs.
  await leadGen.getByRole("link", { name: "Lead gen" }).click();
  await page.waitForURL(/level=adset/);
  const adsets = page.locator("[data-breakdown-table=adset]");
  await expect(adsets.locator("[data-breakdown-row]")).toHaveCount(2);
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs).toContainText("All campaigns");
  await expect(crumbs).toContainText("Lead gen");
  await adsets.getByRole("link", { name: "India 25-45" }).click();
  await page.waitForURL(/level=ad&/);
  const ads = page.locator("[data-breakdown-table=ad]");
  await expect(ads.locator("[data-breakdown-row]")).toHaveCount(1);
  await expect(ads.locator("[data-breakdown-row='9001'] [data-label='Booked']")).toHaveText("0");
  await expect(ads.locator("[data-breakdown-row='9001'] [data-label='Showed']")).toHaveText("0");
  await expect(crumbs).toContainText("India 25-45");
  await page.locator("[data-clear-filter]").click();
  await expect(page.locator("[data-breakdown-table=ad] [data-breakdown-row]")).toHaveCount(3);

  // Search.
  await page.getByRole("searchbox", { name: "Search campaigns, ad sets and ads" }).fill("banner");
  await page.getByRole("searchbox", { name: "Search campaigns, ad sets and ads" }).press("Enter");
  await expect(page.locator("[data-breakdown-table=ad] [data-breakdown-row]")).toHaveCount(1);
  await expect(page.locator("[data-breakdown-row='9003']")).toContainText("Campaign paused");

  // Creatives, best 3-second view rate first.
  await page.goto(`${base}?range=maximum&level=creative&sort=hook_rate`);
  const cards = page.locator("[data-creative]");
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toHaveAttribute("data-creative", "9001");
  await expect(cards.first()).toContainText("Hear from our patients");
  await expect(cards.first().getByLabel("Video watch rates")).toContainText("30.0%");
  await shot(page, "creatives");

  // Phone: no sideways scrolling of the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?range=maximum&level=campaign`);
  await expect(page.locator("[data-breakdown-row='7001']")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await shot(page, "campaigns-phone");

  // The agency view of the same client.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/agency/${agencyId}/meta-ads?client=${subAccountId}&range=maximum&level=campaign`);
  await expect(page.locator("[data-breakdown-table=campaign] [data-breakdown-row='7001'] [data-label='CRM leads']")).toHaveText("2");
  await page.locator("[data-breakdown-row='7001']").getByRole("link", { name: "Lead gen" }).click();
  await page.waitForURL(/level=adset/);
  await expect(page).toHaveURL(new RegExp(`client=${subAccountId}`));
  await expect(page.locator("[data-breakdown-table=adset] [data-breakdown-row]")).toHaveCount(2);
});
