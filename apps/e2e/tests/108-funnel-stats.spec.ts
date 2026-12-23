import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, pickDates, unique } from "./helpers";

// docs/FUNNELS.md "Stats": the published pages count their views; the Stats tab shows views, visitors and opt-ins per step.
test("funnel stats: views, unique visitors and opt-ins per step", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Stats");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url();
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href");

  // A visitor opens the opt-in page twice, then opts in and lands on the delivery page.
  const visitor = await browser.newPage();
  await visitor.goto(optinUrl!);
  await visitor.reload();
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Priya Sharma");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 12345");
  await form.getByRole("textbox", { name: "Email*" }).fill(`${unique("stats")}@gmail.com`);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL(/free-guide-thank-you/);
  await eventually(async () => {
    const [r] = await db<{ n: number }[]>`select count(*)::int as n from page_visits where sub_account_id = ${subAccountId}`;
    return r!.n >= 2 ? r : undefined;
  }, "both pages' views");

  // The team's Stats tab.
  await page.goto(`${funnelUrl}?tab=stats&days=7`);
  const optin = page.locator('tr[data-step="Opt-in page"]');
  await expect(optin.locator("td").nth(1)).toHaveText("2");
  await expect(optin.locator("td").nth(2)).toHaveText("1");
  await expect(optin.locator("td").nth(3)).toHaveText("1");
  await expect(optin.locator("td").nth(4)).toHaveText("100.0%");
  const thanks = page.locator("tr[data-step]").nth(1);
  await expect(thanks.locator("td").nth(1)).toHaveText("1");
  await expect(thanks.locator("td").nth(3)).toHaveText("0");
  await expect(page.getByRole("button", { name: "Date range: Last 7 days" })).toBeVisible();
  // Nobody came yesterday.
  await pickDates(page, "yesterday");
  await expect(page).toHaveURL(/tab=stats&range=yesterday/);
  await expect(optin.locator("td").nth(1)).toHaveText("0");
});
