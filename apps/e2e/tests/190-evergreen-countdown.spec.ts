import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Evergreen countdown".
test("pages: an evergreen countdown gives each visitor their own deadline, then sends them on", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Evergreen");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Offer");
  await dialog.getByLabel("Web address").fill("offer-evergreen");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const countdown = { id: "cd1", type: "countdown", heading: "This price ends in", endsAt: "2026-01-01T10:00:00+05:30", expiredText: "The offer has ended.", ctaLabel: null, ctaHref: "" };
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Special offer", body: "Hello." }, countdown])}::jsonb) where id = ${pageId}`;
  await page.reload();

  // The date in the past would show "ended"; switching to evergreen gives every visitor 20 minutes instead.
  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Countdown", { exact: true }) });
  await section.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Countdown settings" });
  await sheet.getByLabel("Counts down to").selectOption("evergreen");
  await expect(sheet.locator("#countdown-length")).toHaveValue("15");
  await sheet.locator("#countdown-length").fill("20");
  await sheet.getByLabel("Then send visitors to").fill("#closed");
  await page.keyboard.press("Escape");
  await expect(section.getByRole("timer")).toBeVisible();

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect
    .poll(async () => {
      const [row] = await db`select content from pages where id = ${pageId}`;
      const s = (row!.content.sections as { id: string; evergreenMinutes?: number; expiredHref?: string }[]).find((x) => x.id === "cd1");
      return [s?.evergreenMinutes ?? null, s?.expiredHref ?? null];
    })
    .toEqual([20, "#closed"]);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const path = `/p/${subAccountId}/offer-evergreen`;
  const key = `asr-countdown:${path}:cd1`;

  // A new visitor starts at 20 minutes, remembered in their browser.
  const fresh = await browser.newPage();
  await fresh.goto(path);
  const timer = fresh.getByRole("timer");
  await expect(timer).toBeVisible();
  await expect(timer.locator("div").filter({ hasText: "Minutes" }).locator("p").first()).toHaveText(/^(19|20)$/);
  const started = await fresh.evaluate((k) => window.localStorage.getItem(k), key);
  expect(Number(started)).toBeGreaterThan(Date.now() - 120_000);
  await fresh.reload();
  expect(await fresh.evaluate((k) => window.localStorage.getItem(k), key)).toBe(started);

  // Someone who first came 21 minutes ago sees it ended and is sent on.
  const ctx = await browser.newContext();
  await ctx.addInitScript(([k, v]) => window.localStorage.setItem(k!, v!), [key, String(Date.now() - 21 * 60_000)]);
  const late = await ctx.newPage();
  await late.goto(path);
  await expect(late.getByText("The offer has ended.")).toBeVisible();
  await expect(late).toHaveURL(/#closed$/);
  await expect(late.getByRole("timer")).toHaveCount(0);
  await ctx.close();
});
