import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Meta Ads Phase 4 (docs/META_ADS.md "Funnel" and "Custom metrics"): the Funnel tab's waterfall with its filters on the
// client's page and the agency view; a custom metric from a template as a KPI card, a table column, a sort and in a
// saved view; Customize's Apply writing the cards and the columns together; and its Apply bar pinned at the bottom.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());
const count = (page: Page, key: string) => page.locator(`[data-funnel-step='${key}']`).getAttribute("data-count");

test("Meta Ads funnel, custom metrics and the Customize fixes", async ({ page }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Funnel");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  await db`insert into meta_ad_accounts (agency_id, sub_account_id, ad_account_id, account_name, source, currency)
    values (${agencyId}, ${subAccountId}, 'act_31415926', 'Shop ads', 'agency', 'INR')`;
  await db`insert into meta_daily_insights (agency_id, sub_account_id, ad_account_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, currency,
      spend, impressions, reach, clicks, inline_link_clicks, add_to_cart, meta_purchases)
    values (${agencyId}, ${subAccountId}, 'act_31415926', current_date - 1, '7101', 'Leads', '8101', 'Broad', '9101', 'Reel', 'INR', 1000, 4000, 2000, 80, 60, 10, 4),
           (${agencyId}, ${subAccountId}, 'act_31415926', current_date - 1, '7102', 'Retarget', '8102', 'Warm', '9102', 'Static', 'INR', 500, 1000, 800, 20, 15, 0, 0)`;

  // Asha and Bala came from the Reel, Chitra from the Static; Dev from Google (not in any of it).
  const contact = async (name: string, fields: Record<string, string>) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, custom_fields)
      values (${agencyId}, ${subAccountId}, ${name}, ${JSON.stringify(fields)}::text::jsonb) returning id`;
    return c!.id;
  };
  const asha = await contact("Asha", { utm_source: "facebook", utm_campaign_id: "7101", utm_ad_id: "9101" });
  const bala = await contact("Bala", { utm_source: "facebook", utm_campaign_id: "7101", utm_ad_id: "9101" });
  const chitra = await contact("Chitra", { utm_source: "facebook", utm_campaign_id: "7102", utm_ad_id: "9102" });
  const dev = await contact("Dev", { utm_source: "google" });

  const [pipeline] = await db<{ id: string }[]>`insert into pipelines ${db({ ...ids, name: "Sales" })} returning id`;
  const stages = await db<{ id: string; name: string }[]>`insert into pipeline_stages ${db(
    ["New", "Proposal", "Negotiation"].map((name, position) => ({ ...ids, pipeline_id: pipeline!.id, name, position })),
  )} returning id, name`;
  const stage = (n: string) => stages.find((s) => s.name === n)!.id;
  const deal = async (contactId: string, value: string) => {
    const [d] = await db<{ id: string }[]>`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
      values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage("New")}, ${contactId}, 'Deal', ${value}) returning id`;
    return d!.id;
  };
  const won = await deal(asha, "1000");
  await db`update opportunities set stage_id = ${stage("Negotiation")} where id = ${won}`;
  await db`update opportunities set status = 'won' where id = ${won}`;
  const lost = await deal(bala, "500");
  await db`update opportunities set stage_id = ${stage("Proposal")} where id = ${lost}`;
  await db`update opportunities set stage_id = ${stage("New")}, status = 'lost' where id = ${lost}`;
  await deal(chitra, "200");
  await deal(dev, "9999");

  // ── The Funnel tab ──
  const base = `/s/${subAccountId}/meta-ads`;
  await page.goto(`${base}?range=maximum`);
  const tabs = page.getByRole("navigation", { name: "Meta Ads views" });
  await tabs.getByRole("link", { name: "Funnel", exact: true }).click();
  await expect(page).toHaveURL(/level=funnel/);
  const funnel = page.locator("[data-meta-funnel]");
  await expect(funnel).toBeVisible();
  // No views bar on the funnel.
  await expect(page.locator("[data-meta-views]")).toHaveCount(0);
  expect(await count(page, "impressions")).toBe("5000");
  expect(await count(page, "link_clicks")).toBe("75");
  expect(await count(page, "leads")).toBe("3");
  expect(await count(page, "deals")).toBe("3");
  expect(await count(page, `stage:${stage("Proposal")}`)).toBe("2");
  expect(await count(page, `stage:${stage("Negotiation")}`)).toBe("1");
  expect(await count(page, "won")).toBe("1");
  await expect(page.locator(`[data-funnel-step='stage:${stage("Proposal")}'] [data-funnel-value]`)).toContainText("1,500");
  await expect(page.locator(`[data-funnel-step='stage:${stage("Proposal")}'] [data-funnel-drop]`)).toContainText("−1");
  await expect(page.locator("[data-funnel-leak='Abandoned carts']")).toContainText("6");
  await expect(page.locator("[data-funnel-leak='Lost deals']")).toContainText("500");
  await shot(page, "funnel");

  // Narrowed to a campaign: only Chitra's lead, and the Static's numbers.
  await page.locator("[data-funnel-filter=campaign]").selectOption("7102");
  await expect(page).toHaveURL(/campaign=7102/);
  await expect.poll(() => count(page, "leads")).toBe("1");
  expect(await count(page, "impressions")).toBe("1000");
  // All pipelines: no stages.
  await page.locator("[data-funnel-filter=pipeline]").selectOption("all");
  await expect(page).toHaveURL(/pipeline=all/);
  await expect(page.locator("[data-funnel-step^='stage:']")).toHaveCount(0);
  await page.locator("[data-clear-filter]").click();
  await expect.poll(() => count(page, "leads")).toBe("3");

  // Phone: fits without sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(funnel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await shot(page, "funnel-phone");
  await page.setViewportSize({ width: 1280, height: 800 });

  // ── A custom metric from a template, as a KPI card ──
  await page.goto(`${base}?range=maximum`);
  await page.locator("[data-customize-view]").click();
  const panel = page.locator("[data-customize-panel]");
  await expect(panel).toBeVisible();
  await panel.locator("[data-customize-tab=custom]").click();
  await panel.locator("[data-custom-template=abandoned_carts]").click();
  await expect(panel.locator("[data-custom-formula]")).toHaveValue("meta_add_to_cart - meta_purchases");
  await expect(panel.locator("[data-formula-check]")).toBeVisible();
  await panel.locator("[data-preview-custom-metric]").click();
  await expect(panel.locator("[data-custom-preview]")).toContainText("6");
  // A bad formula is refused before saving.
  await panel.locator("[data-custom-formula]").fill("meta_add_to_cart - nope");
  await expect(panel.locator("[data-save-custom-metric]")).toBeDisabled();
  await panel.locator("[data-custom-formula]").fill("meta_add_to_cart - meta_purchases");
  await panel.locator("[data-save-custom-metric]").click();
  await expect.poll(async () => (await db`select 1 from meta_ads_custom_metrics where sub_account_id = ${subAccountId}`).length).toBe(1);
  const [metric] = await db<{ key: string; owner_id: string | null; lower_is_better: boolean }[]>`select key, owner_id, lower_is_better from meta_ads_custom_metrics where sub_account_id = ${subAccountId}`;
  expect(metric!.owner_id).not.toBeNull();
  expect(metric!.lower_is_better).toBe(true);
  const key = metric!.key;
  await expect(panel.locator(`[data-custom-metric='${key}']`)).toBeVisible();
  // Saved from the Overview, it's added to the cards; Apply shows it.
  await expect(panel.locator(`[data-custom-card='${key}']`)).toHaveAttribute("aria-pressed", "true");
  await panel.locator("[data-apply-view]").click();
  await page.waitForURL(new RegExp(`cards=[^&]*${key}`));
  await expect(page.locator(`[data-kpi-card='${key}']`)).toContainText("6");
  await shot(page, "custom-card");

  // ── As a table column and a sort, saved in a view ──
  await page.goto(`${base}?range=maximum&level=campaign`);
  await page.locator("[data-customize-view]").click();
  await panel.locator("[data-customize-tab=custom]").click();
  await panel.locator(`[data-custom-column='${key}']`).click();
  await panel.locator("[data-apply-view]").click();
  await page.waitForURL(new RegExp(`cols=[^&]*${key}`));
  await expect(page.locator(`[data-breakdown-table=campaign] thead th[data-column='${key}']`)).toBeVisible();
  await expect(page.locator(`[data-breakdown-row='7101'] [data-label='Abandoned carts']`)).toHaveText("6");
  // Lower is better: the smallest first.
  await page.goto(`${page.url()}&sort=${key}`);
  const rows = await page.locator("[data-breakdown-table=campaign] tbody [data-breakdown-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-breakdown-row")));
  expect(rows).toEqual(["7102", "7101"]);

  await page.locator("[data-customize-view]").click();
  await panel.getByLabel("View name").fill("Leaks");
  await panel.locator("[data-save-view]").getByRole("button", { name: "Save view" }).click();
  await page.waitForURL(/view=[0-9a-f-]{36}/);
  const [view] = await db<{ columns: string[] }[]>`select columns from meta_ads_views where sub_account_id = ${subAccountId}`;
  expect(view!.columns).toContain(key);
  await expect(page.locator(`[data-breakdown-table=campaign] thead th[data-column='${key}']`)).toBeVisible();

  // ── Apply writes the cards and the columns together, whichever tab was open ──
  await page.goto(`${base}?range=maximum&level=campaign`);
  await page.locator("[data-customize-view]").click();
  await panel.getByRole("tab", { name: /KPI cards/ }).click();
  await panel.locator("[data-metric-option=hook_rate]").check();
  await panel.getByRole("tab", { name: /Table columns/ }).click();
  await panel.locator("[data-metric-option=frequency]").check();
  await panel.locator("[data-apply-view]").click();
  await page.waitForURL(/cols=/);
  const applied = new URL(page.url());
  expect(applied.searchParams.get("cards")?.split(",")).toContain("hook_rate");
  expect(applied.searchParams.get("cols")?.split(",")).toContain("frequency");

  // ── The Apply bar stays at the panel's bottom, opaque, on a desktop and a phone ──
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(`${base}?range=maximum&level=campaign`);
    await page.locator("[data-customize-view]").click();
    await expect(panel).toBeVisible();
    const footer = page.locator("[data-sheet-footer]");
    await expect(footer).toBeInViewport();
    // Scroll the list all the way: the bar stays put and nothing shows through it.
    await panel.locator("[data-metric-option]").last().scrollIntoViewIfNeeded();
    const box = (await footer.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(size.height - 2);
    const bg = await footer.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toMatch(/rgba\(.*,\s*0(\.\d+)?\)$/);
    expect(bg).not.toBe("transparent");
    const onTop = await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("[data-sheet-footer]"), [box.x + 8, box.y + 4]);
    expect(onTop).toBe(true);
    await shot(page, `customize-footer-${size.width}`);
    await page.keyboard.press("Escape");
  }

  // ── The agency view has the Funnel tab too ──
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/agency/${agencyId}/meta-ads?client=${subAccountId}&range=maximum`);
  await page.getByRole("navigation", { name: "Meta Ads views" }).getByRole("link", { name: "Funnel", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`level=funnel.*|client=${subAccountId}.*level=funnel`));
  await expect(page.locator("[data-meta-funnel]")).toBeVisible();
  expect(await count(page, "leads")).toBe("3");
  await page.locator("[data-funnel-filter=campaign]").selectOption("7101");
  await expect(page).toHaveURL(new RegExp(`client=${subAccountId}`));
  await expect.poll(() => count(page, "leads")).toBe("2");
});
