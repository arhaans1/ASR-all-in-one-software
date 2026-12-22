import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// A funnel's own domain (docs/FUNNELS.md "A funnel's domain"): Settings → Domain, and the links it changes.

async function addDomain(page: Page, subAccountId: string, hostname: string) {
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Domain").fill(hostname);
  await dialog.getByRole("button", { name: "Add domain" }).click();
  await expect(dialog).toBeHidden();
}

test("a funnel's domain: automatic by default, picked in Settings, and never a member portal's", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "FunnelDomain");
  const id = Date.now().toString(36);
  const [first, second, waiting, portal] = [`one-${id}.example.com`, `two-${id}.example.com`, `waiting-${id}.example.com`, `community-${id}.example.com`] as const;
  for (const h of [first, second, waiting, portal]) await addDomain(page, subAccountId, h);
  // DNS can't be checked here, so the domains go live in the database.
  await db`update domains set status = 'active' where hostname in ${db([first, second, portal])}`;
  await db`update domains set purpose = 'portal' where hostname = ${portal}`;

  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Domain funnel");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url().split("?")[0]!;

  // Only live site domains are offered.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${funnelUrl}?tab=settings`);
  const picker = page.getByLabel("Funnel domain");
  await expect(picker).toHaveValue("");
  expect((await picker.locator("option").allTextContents()).map((x) => x.trim())).toEqual([`Automatic (${first})`, first, second]);
  await picker.selectOption({ label: second });
  await page.getByRole("button", { name: "Save domain" }).click();
  await expect(page.getByText("Funnel domain saved.")).toBeVisible();
  // Fits a phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOTS) await page.locator("[data-funnel-domain]").evaluate((e) => e.scrollIntoView({ block: "center" }));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/domain-390.png` });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await expect(picker.locator("option:checked")).toHaveText(second);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/domain-1280.png` });
  await page.goto(funnelUrl);
  await expect(page.getByText(second).first()).toBeVisible();
  await expect(page.getByText(first)).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/steps-1280.png` });

  // Back to automatic.
  await page.goto(`${funnelUrl}?tab=settings`);
  await picker.selectOption("");
  await page.getByRole("button", { name: "Save domain" }).click();
  await expect(page.getByText("Funnel domain saved.")).toBeVisible();
  await page.goto(funnelUrl);
  await expect(page.getByText(first).first()).toBeVisible();
});
