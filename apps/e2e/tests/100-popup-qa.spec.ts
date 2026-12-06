import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("a draft funnel's live form warns that its automation won't run; on a phone the consent tap lands and the dial code fits", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PopQA");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Hair guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url();

  // The funnel is still a draft, but its opt-in form was switched on (e.g. embedded on another site).
  const [optin] = await db`select content->'popup'->>'formId' as form_id from pages where sub_account_id = ${subAccountId} and content->'popup'->>'formId' is not null`;
  const formId = optin!.form_id as string;
  await db`update forms set status = 'active' where id = ${formId}`;

  await page.goto(funnelUrl);
  const notice = page.locator("[data-idle-automations]");
  await expect(notice).toContainText("is a draft");
  await expect(notice).toContainText("Publish the funnel");
  await page.goto(`/s/${subAccountId}/forms/${formId}`);
  await expect(page.locator("[data-idle-automations]")).toContainText("no deal is created");
  await notice.getByRole("link").first().click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);

  // A phone visitor types a number the check rejects, then taps the consent box straight away.
  const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const visitor = await ctx.newPage();
  await visitor.goto(`/f/${formId}`);
  await visitor.getByRole("textbox", { name: /Name/ }).fill("Asha");
  await visitor.getByRole("textbox", { name: /WhatsApp number/ }).fill("9999999999");
  const consent = visitor.getByRole("checkbox", { name: /I agree/ });
  await consent.tap();
  await expect(consent).toBeChecked();
  await expect(visitor.getByText("That doesn't look like a real number")).toBeVisible();

  // Closed, the country picker shows just the flag and dial code, uncut; the full list is still there.
  const dial = visitor.locator(".asr-dial");
  await expect(dial).toHaveText("🇮🇳 +91");
  expect(await dial.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const country = visitor.getByLabel("Country");
  await expect(country).toHaveValue("IN");
  await country.selectOption("GB");
  await expect(dial).toHaveText("🇬🇧 +44");
  await ctx.close();
});
