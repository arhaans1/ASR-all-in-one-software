import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Microsoft Clarity (docs/CLARITY.md): Reporting's segmented tabs (Overview | Google Analytics | Microsoft Clarity) on a
// computer and a phone; the setup card saves the project and token and reads the numbers once (the mock stands in for
// Clarity's Data Export API); the report shows them with links into Clarity; a second Refresh waits for its cooldown.
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
const TOKEN = "e2e-clarity-token-0123456789";
const calls = async (page: Page) => ((await (await page.request.get("http://127.0.0.1:4010/__mock/requests?service=clarity")).json()) as unknown[]).length;

test("Microsoft Clarity: the Reporting tabs, connecting, the daily report and the refresh guard", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "Clarity");
  const base = `/s/${subAccountId}/reporting`;

  // The three views as one segmented control; the current one is marked.
  await page.goto(base);
  const tabs = page.locator("[data-reporting-tabs]");
  await expect(tabs.locator("[data-reporting-overview-link]")).toHaveAttribute("aria-current", "page");
  await expect(tabs.locator("[data-ga-report-link]")).toHaveAttribute("href", `${base}/google-analytics`);
  await tabs.locator("[data-clarity-report-link]").click();
  await expect(page).toHaveURL(new RegExp(`${base}/clarity$`));
  await expect(page.locator("[data-reporting-tabs] [data-clarity-report-link]")).toHaveAttribute("aria-current", "page");

  // Not set up yet: the setup card. The project id takes letters and digits only (checked again on the server).
  const setup = page.locator("[data-clarity-setup]");
  await expect(setup).toContainText("Settings → Overview");
  await expect(setup).toContainText("Settings → Data Export");
  await setup.locator("[data-clarity-project-input]").fill('bad"><id');
  expect(await setup.locator("[data-clarity-project-input]").evaluate((el) => (el as HTMLInputElement).validity.valid)).toBe(false);

  // A wrong token: saved, and the test says Clarity refused it.
  const before = await calls(page);
  await setup.locator("[data-clarity-project-input]").fill("e2eproj01");
  await setup.locator("[data-clarity-token-input]").fill("wrong-token-wrong-token-wrong");
  await setup.getByRole("button", { name: "Save & test connection" }).click();
  await expect(page.locator("[data-clarity-error]")).toContainText("refused the API token");
  expect(await calls(page)).toBe(before + 1);
  const [saved] = await db`select project_id, token_hint, encrypted_token from clarity_settings where sub_account_id = ${subAccountId}`;
  expect(saved).toMatchObject({ project_id: "e2eproj01", token_hint: "rong" });
  expect(saved!.encrypted_token).not.toContain("wrong-token");

  // The right token (Settings dialog; the token is never shown back, only its last 4 characters).
  // A new token can be tested at once (the hour between refreshes starts over with it).
  await page.locator("[data-clarity-connection]").getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('input[name="token"]')).toHaveValue("");
  await expect(dialog).toContainText("••••rong");
  await dialog.locator('input[name="token"]').fill(TOKEN);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-clarity-kpis]")).toContainText("2,400");
  expect(await calls(page)).toBe(before + 2);

  const kpis = page.locator("[data-clarity-kpis]");
  await expect(kpis).toContainText("1,875"); // distinct users
  await expect(kpis).toContainText("2.40"); // pages per session
  await expect(kpis).toContainText("59%"); // scroll depth
  const issues = page.locator("[data-clarity-issues]");
  for (const label of ["Dead clicks", "Rage clicks", "Quick backs", "Excessive scrolling", "Script errors"]) await expect(issues).toContainText(label);
  await expect(issues).toContainText("14%"); // dead clicks: 14.2% of sessions
  await expect(issues).toContainText("3.4%"); // rage clicks
  await expect(page.locator("[data-clarity-pages]")).toContainText("/free-masterclass");
  await expect(page.locator("[data-clarity-devices]")).toContainText("Mobile");
  await expect(page.locator("[data-clarity-open]")).toHaveAttribute("href", "https://clarity.microsoft.com/projects/view/e2eproj01");
  await expect(page.locator("[data-clarity-heatmaps]")).toHaveAttribute("href", "https://clarity.microsoft.com/projects/view/e2eproj01/heatmaps");
  await expect(page.locator("[data-clarity-recordings]")).toHaveAttribute("href", "https://clarity.microsoft.com/projects/view/e2eproj01/impressions");
  await shot(page, "clarity-desktop");

  // Refresh right away: the cooldown, and Clarity isn't asked again.
  await page.locator("[data-clarity-refresh]").click();
  await expect(page.getByText(/again in/i).first()).toBeVisible();
  expect(await calls(page)).toBe(before + 2);
  // Opening the page again asks nothing either (read today).
  await page.reload();
  await expect(page.locator("[data-clarity-kpis]")).toContainText("2,400");
  expect(await calls(page)).toBe(before + 2);

  // A phone: the tabs fill the width as equal segments, and nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/clarity`);
  await expect(page.locator("[data-clarity-kpis]")).toContainText("2,400");
  const box = await page.locator("[data-reporting-tabs] > div").boundingBox();
  expect(box!.width).toBeGreaterThan(330);
  for (const sel of ["[data-reporting-overview-link]", "[data-ga-report-link]", "[data-clarity-report-link]"]) {
    const b = await page.locator(`[data-reporting-tabs] ${sel}`).boundingBox();
    expect(b!.height).toBeGreaterThanOrEqual(40);
    expect(b!.width).toBeGreaterThan(90);
  }
  expect(await noSideScroll(page)).toBe(true);
  // Top pages: the visits stay in view next to a long address.
  const visits = await page.locator("[data-clarity-pages] td").filter({ hasText: "1,600" }).boundingBox();
  expect(visits!.x + visits!.width).toBeLessThanOrEqual(390);
  await shot(page, "clarity-phone");
  await page.goto(base);
  await expect(page.locator("[data-reporting-tabs] [data-ga-report-link]")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });

  // Disconnect: the token and numbers go; the setup card is back.
  await page.goto(`${base}/clarity`);
  page.once("dialog", (d) => d.accept());
  await page.locator("[data-clarity-disconnect]").click();
  await expect(page.locator("[data-clarity-setup]")).toBeVisible();
  expect(await db`select 1 from clarity_settings where sub_account_id = ${subAccountId}`).toHaveLength(0);
  expect(await db`select 1 from clarity_snapshots where sub_account_id = ${subAccountId}`).toHaveLength(0);
});
