import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Meta Ads views (docs/META_ADS.md "Metrics, cards and columns"): preset chips switch the Overview's KPI cards and the
// tables' columns, Customize reorders and saves a view (pinned, opens by default), and the agency view's tabs switch
// on the first click, on a desktop and a phone.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

const headings = (page: Page, level: string) => page.locator(`[data-breakdown-table=${level}] thead th[data-column]`).evaluateAll((ths) => ths.map((th) => th.getAttribute("data-column")));

test("Meta Ads views: presets, customize, save, default and the agency tabs", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Views");
  await db`insert into meta_ad_accounts (agency_id, sub_account_id, ad_account_id, account_name, source, currency)
    values (${agencyId}, ${subAccountId}, 'act_27182818', 'Shop ads', 'agency', 'INR')`;
  await db`insert into meta_daily_insights (agency_id, sub_account_id, ad_account_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, currency,
      spend, impressions, reach, clicks, inline_link_clicks, outbound_clicks, unique_outbound_clicks, meta_leads,
      video_3s_plays, video_p25_watched, video_p50_watched, video_p75_watched, video_p100_watched, video_thruplay)
    values (${agencyId}, ${subAccountId}, 'act_27182818', current_date - 1, '7101', 'Spring sale', '8101', 'Broad', '9101', 'Reel', 'INR',
      1000, 4000, 2000, 80, 60, 50, 40, 4, 1000, 600, 400, 200, 100, 150)`;

  const base = `/s/${subAccountId}/meta-ads`;
  await page.goto(`${base}?range=maximum&level=campaign`);
  const chips = page.getByRole("navigation", { name: "Views", exact: true });
  await expect(chips.locator("[data-view-chip=standard]")).toHaveAttribute("aria-current", "page");
  expect(await headings(page, "campaign")).toEqual(expect.arrayContaining(["spend", "crm_leads", "booked", "showed", "true_roas"]));

  // A preset changes the columns (and keeps the drill level).
  await chips.locator("[data-view-chip=creative_testing]").click();
  await page.waitForURL(/view=creative_testing/);
  await expect(chips.locator("[data-view-chip=creative_testing]")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-breakdown-table=campaign] thead th[data-column=hook_rate]")).toBeVisible();
  await expect(page.locator("[data-breakdown-row='7101'] [data-label='Hook rate']")).toHaveText("25.0%");
  expect(await headings(page, "campaign")).not.toContain("booked");
  await expect(page).toHaveURL(/level=campaign/);

  // The Overview's cards follow the view too.
  await page.goto(`${base}?range=maximum&view=executive`);
  const kpis = page.locator("[data-kpi-cards]");
  await expect(kpis).toBeVisible();
  const execCards = await kpis.locator("[data-kpi-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-kpi-card")));
  expect(execCards.length).toBeGreaterThan(2);
  await expect(kpis.locator("[data-kpi-card=spend]")).toContainText("₹1,000");

  // Customize: add a card and a column, move a column up, apply (address only), then save as a pinned default view.
  await page.goto(`${base}?range=maximum&level=campaign`);
  await page.locator("[data-customize-view]").click();
  const panel = page.locator("[data-customize-panel]");
  await expect(panel).toBeVisible();
  // On a table it opens on the columns; the cards are the other tab.
  await expect(panel.getByRole("tab", { name: /Table columns/ })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("tab", { name: /KPI cards/ }).click();
  await panel.locator("[data-metric-option=hook_rate]").check();
  await expect(panel.locator("[data-selected-metrics=cards] [data-selected-metric=hook_rate]")).toBeVisible();
  await panel.getByRole("tab", { name: /Table columns/ }).click();
  await panel.locator("[data-metric-option=frequency]").check();
  await panel.getByRole("button", { name: "Move Frequency up" }).click();
  const selectedCols = await panel.locator("[data-selected-metrics=columns] [data-selected-metric]").evaluateAll((els) => els.map((e) => e.getAttribute("data-selected-metric")));
  expect(selectedCols.slice(-2)).toEqual(["frequency", "true_roas"]);
  await shot(page, "customize");
  await panel.locator("[data-apply-view]").click();
  await page.waitForURL(/cols=/);
  await expect(page.locator("[data-view-modified]")).toBeVisible();
  await expect(page.locator("[data-breakdown-row='7101'] [data-label='Frequency']")).toHaveText("2.00");

  await page.locator("[data-customize-view]").click();
  await panel.getByLabel("View name").fill("Weekly review");
  await panel.getByLabel("Open by default").check();
  await panel.locator("[data-save-view]").getByRole("button", { name: "Save view" }).click();
  await page.waitForURL(/view=[0-9a-f-]{36}/);
  const [saved] = await db<{ id: string; owner_id: string | null; columns: string[]; is_default: boolean; pinned: boolean }[]>`
    select id, owner_id, columns, is_default, pinned from meta_ads_views where sub_account_id = ${subAccountId}`;
  expect(saved).toMatchObject({ is_default: true, pinned: true });
  expect(saved!.owner_id).not.toBeNull();
  expect(saved!.columns.slice(-2)).toEqual(["frequency", "true_roas"]);
  await expect(chips.locator(`[data-view-chip='${saved!.id}']`)).toHaveAttribute("aria-current", "page");

  // It opens by default; Standard is still one click away.
  await page.goto(`${base}?range=maximum&level=campaign`);
  await expect(chips.locator(`[data-view-chip='${saved!.id}']`)).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-breakdown-row='7101'] [data-label='Frequency']")).toHaveText("2.00");
  await chips.locator("[data-view-chip=standard]").click();
  await expect(chips.locator("[data-view-chip=standard]")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-breakdown-table=campaign] thead th[data-column=frequency]")).toHaveCount(0);

  // Phone: chips and the panel fit without sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?range=maximum&level=campaign`);
  await expect(page.locator("[data-meta-views]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.locator("[data-customize-view]").click();
  await expect(panel).toBeVisible();
  // Once it has slid in, the panel fits the screen.
  await expect.poll(async () => panel.boundingBox().then((b) => (b ? Math.round(b.x + b.width) : 9999))).toBeLessThanOrEqual(390);
  expect((await panel.boundingBox())!.x).toBeGreaterThanOrEqual(0);
  await expect(page.locator("[data-apply-view]")).toBeInViewport();
  await shot(page, "customize-phone");
  await page.keyboard.press("Escape");

  // Delete the saved view (asks first).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${base}?range=maximum&level=campaign&view=${saved!.id}`);
  await page.locator("[data-customize-view]").click();
  page.once("dialog", (d) => void d.accept());
  await page.locator("[data-delete-view]").click();
  await expect.poll(async () => (await db`select 1 from meta_ads_views where sub_account_id = ${subAccountId}`).length).toBe(0);

  // Agency view: every tab switches the address and the active tab on the first click, with the views bar.
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(`/agency/${agencyId}/meta-ads?client=${subAccountId}&range=maximum`);
    const tabs = page.getByRole("navigation", { name: "Meta Ads views" });
    await expect(tabs).toBeVisible();
    for (const [name, level] of [
      ["Campaigns", "campaign"],
      ["Ad sets", "adset"],
      ["Ads", "ad"],
      ["Creatives", "creative"],
      ["Overview", null],
    ] as const) {
      await tabs.getByRole("link", { name, exact: true }).click();
      if (level) await expect(page).toHaveURL(new RegExp(`level=${level}(&|$)`));
      else await expect(page).not.toHaveURL(/level=/);
      await expect(tabs.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page).toHaveURL(new RegExp(`client=${subAccountId}`));
    }
    await expect(page.locator("[data-meta-views]")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }

  // Phase 2 polish: the unmatched notice reads "an ad set" / "an ad".
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, custom_fields)
    values (${agencyId}, ${subAccountId}, 'Stray', ${JSON.stringify({ utm_source: "facebook", utm_campaign: "Nothing like this" })}::text::jsonb) returning id`;
  expect(contact).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${base}?range=maximum&level=adset`);
  await expect(page.getByText("Not matched to an ad set here")).toBeVisible();
  await page.goto(`${base}?range=maximum&level=ad`);
  await expect(page.getByText("Not matched to an ad here")).toBeVisible();
});
