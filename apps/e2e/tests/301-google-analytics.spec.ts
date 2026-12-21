import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Google Analytics (docs/GOOGLE_ANALYTICS.md): the connect prompt (with the free-property hint) sends people to Google's
// read-only consent screen; with a linked property, the Reporting tab shows the stored days on a computer and a phone;
// the agency page lists the client's property; Pages → Tracking overrides the Measurement ID.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

test("Google Analytics: connect, the report from stored days, the agency page and the GA4 ID", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "GA");
  const base = `/s/${subAccountId}/reporting/google-analytics`;

  // Nothing linked yet: connect, and how to get a free GA4 property.
  await page.goto(base);
  await expect(page.locator("[data-ga-connect]")).toHaveText("Connect Google Analytics");
  await expect(page.locator("[data-ga-create-hint] a")).toHaveAttribute("href", /^https:\/\/analytics\.google\.com\//);
  const href = await page.locator("[data-ga-connect]").getAttribute("href");
  const start = await page.request.get(href!, { maxRedirects: 0 });
  expect([302, 303, 307]).toContain(start.status());
  const google = new URL(start.headers().location!);
  expect(google.host).toBe("accounts.google.com");
  expect(google.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/analytics.readonly");
  expect(google.searchParams.get("client_id")).toBe("e2e-ga-client");
  expect(google.searchParams.get("redirect_uri")).toMatch(/\/api\/google-analytics\/callback$/);
  // The Reporting page links to the tab.
  await page.goto(`/s/${subAccountId}/reporting`);
  await expect(page.locator("[data-ga-report-link]")).toHaveAttribute("href", base);

  // A linked property with stored days (as the sync saves them; just synced, so nothing is fetched).
  await db`insert into ga_links (agency_id, sub_account_id, source, property_id, property_name, account_name, measurement_id)
    values (${agencyId}, ${subAccountId}, 'agency', '424242', 'Clinic website', 'Clinic', 'G-E2ETEST01')`;
  await db`insert into ga_sync (agency_id, sub_account_id, property_id, synced_at, backfilled_from, backfill_done_at)
    values (${agencyId}, ${subAccountId}, '424242', now(), current_date - 90, now())`;
  const row = (kind: string, d1 = "", d2 = "", d3 = "") =>
    db`insert into ga_daily_metrics (agency_id, sub_account_id, property_id, date, kind, dim1, dim2, dim3, sessions, total_users, new_users, active_users, engaged_sessions, engagement_seconds, key_events)
      values (${agencyId}, ${subAccountId}, '424242', current_date - 3, ${kind}, ${d1}, ${d2}, ${d3}, 1200, 900, 400, 850, 780, 51000, 37)`;
  await row("total");
  await row("location", "India", "Maharashtra", "Pune");
  await row("source", "google", "cpc", "diwali_offer");
  await row("landing", "/free-masterclass");
  await row("device", "mobile");

  await page.goto(`${base}?range=last_30d`);
  await expect(page.locator("[data-ga-connection]")).toContainText("Clinic website");
  const kpis = page.locator("[data-ga-kpis]");
  await expect(kpis).toContainText("1,200");
  await expect(kpis).toContainText("Conversions (key events)");
  await expect(kpis).toContainText("65.0%"); // engagement rate: 780 of 1,200
  await expect(kpis).toContainText("35.0%"); // bounce rate
  await expect(kpis).toContainText("1m 00s"); // 51,000 s over 850 active users
  await expect(page.locator("[data-ga-location]")).toContainText("India");
  await expect(page.locator("[data-ga-sources]")).toContainText("google / cpc");
  await expect(page.locator("[data-ga-campaigns]")).toContainText("diwali_offer");
  await expect(page.locator("[data-ga-landing]")).toContainText("/free-masterclass");
  await expect(page.locator("[data-ga-devices]")).toContainText("Mobile");
  await page.goto(`${base}?range=last_30d&loc=city`);
  await expect(page.locator("[data-ga-location]")).toContainText("Pune, Maharashtra");
  await shot(page, "ga-desktop");
  // Dates before the stored days: zeroes, not an error.
  await page.goto(`${base}?range=custom&since=2020-01-01&until=2020-01-31`);
  await expect(page.locator("[data-ga-kpis]")).toBeVisible();

  // A phone: everything fits the width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?range=last_30d`);
  await expect(page.locator("[data-ga-kpis]")).toContainText("1,200");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "ga-phone");
  await page.setViewportSize({ width: 1280, height: 800 });

  // The agency page lists the client's property and Measurement ID.
  await page.goto(`/agency/${agencyId}/google-analytics`);
  await expect(page.locator("[data-ga-agency-connection]")).toContainText("Not connected.");
  await expect(page.locator("[data-ga-agency-connect]")).toBeVisible();
  const clients = page.locator("[data-ga-agency-clients]");
  await expect(clients).toContainText("GA Clinic");
  await expect(clients).toContainText("Clinic website");
  await expect(clients).toContainText("G-E2ETEST01");

  // Pages → Tracking: the linked property's ID is in use; the site's own overrides it.
  await page.goto(`/s/${subAccountId}/pages/tracking`);
  const card = page.locator("[data-ga4-tracking]");
  await expect(card).toContainText("In use: G-E2ETEST01 (linked property)");
  await card.getByLabel("GA4 Measurement ID").fill("g-site1234");
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select ga4_measurement_id as id from site_tracking_settings where sub_account_id = ${subAccountId}`)[0]?.id).toBe("G-SITE1234");
  await page.reload();
  await expect(page.locator("[data-ga4-tracking]").getByLabel("GA4 Measurement ID")).toHaveValue("G-SITE1234");
});
