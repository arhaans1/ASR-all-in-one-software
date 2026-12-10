import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, tick } from "./helpers";

// docs/FUNNELS.md "Announcement bar": a thin bar with text, an optional countdown and button, sticky on the live page.
test("pages: announcement bar with a countdown and button, sticky on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "AnnounceBar");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Sale");
  await dialog.getByLabel("Web address").fill("sale-bar");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const long = "Lots of words. ".repeat(400);
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Our sale", body: long }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });

  // Not offered to the AI; added blank, then moved to the top.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await expect(add.getByRole("combobox", { name: "Section type" }).locator("option", { hasText: "Announcement bar" })).toHaveCount(0);
  await add.getByRole("button", { name: "Announcement bar", exact: true }).click();
  await section("Announcement bar").getByRole("button", { name: "Move up" }).click();

  await section("Announcement bar").getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Announcement bar settings" });
  await sheet.getByLabel("Text").fill("Diwali sale: 30% off ends soon");
  await expect(sheet.getByRole("checkbox", { name: "Stay at the top while scrolling" })).toBeChecked();
  await sheet.getByRole("checkbox", { name: "Show a countdown" }).check();
  await expect(sheet.getByLabel("Ends at")).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const first = (row!.content.sections as { type: string; text?: string; endsAt?: string }[])[0];
    return first?.type === "bar" && first.text === "Diwali sale: 30% off ends soon" && first.endsAt ? first : undefined;
  }, "the saved bar");
  expect(saved).toMatchObject({ sticky: true, ctaLabel: "Claim offer", ctaHref: "#popup" });

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/sale-bar`);
  const bar = visitor.locator("[data-announcement-bar]");
  await expect(bar.getByText("Diwali sale: 30% off ends soon")).toBeVisible();
  await expect(bar.locator("[data-bar-timer]")).toHaveText(/^2d \d\dh \d\dm \d\ds$|^3d \d\dh \d\dm \d\ds$/);
  await expect(bar.getByRole("button", { name: "Claim offer" }).or(bar.getByRole("link", { name: "Claim offer" }))).toBeVisible();
  // Sticky: still on screen after scrolling far down.
  await visitor.mouse.wheel(0, 4000);
  await visitor.waitForTimeout(300);
  const box = await bar.boundingBox();
  expect(box?.y ?? 999).toBeLessThan(5);

  // Once the time has passed, the timer goes and the bar stays.
  await db`update pages set published_content = jsonb_set(published_content, '{sections,0,endsAt}', '"2020-01-01T00:00:00Z"'::jsonb) where id = ${pageId}`;
  // The live page is an edge-cached copy (docs/FUNNELS.md "Speed"): the tick purges it after a change, as within a minute live.
  await tick();
  await visitor.reload();
  await expect(bar.getByText("Diwali sale: 30% off ends soon")).toBeVisible();
  await expect(bar.locator("[data-bar-timer]")).toHaveCount(0);
  await visitor.close();
});

// docs/FUNNELS.md "Evergreen countdowns": each visitor gets their own timer from their first visit.
test("pages: an evergreen countdown runs from each visitor's first visit and ends for them", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Evergreen");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Offer");
  await dialog.getByLabel("Web address").fill("evergreen-offer");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "cd1", type: "countdown", heading: "Offer ends in", endsAt: "2030-01-01T00:00:00Z", expiredText: "This offer has ended.", ctaLabel: null, ctaHref: "#popup" }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Countdown", { exact: true }) });
  await section.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Countdown settings" });
  await sheet.getByLabel("Counts down to").selectOption("evergreen");
  await sheet.getByLabel("Hours").fill("2");
  await sheet.getByLabel("Minutes").fill("30");
  await expect(sheet.getByText("Each visitor gets their own timer")).toBeVisible();
  await page.keyboard.press("Escape");
  await eventually(async () => {
    const [row] = await db`select content -> 'sections' -> 0 ->> 'endsAt' as ends from pages where id = ${pageId}`;
    return row!.ends === "evergreen:150" ? true : undefined;
  }, "the evergreen length saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newContext();
  const p = await visitor.newPage();
  await p.goto(`/p/${subAccountId}/evergreen-offer`);
  const timer = p.getByRole("timer");
  await expect(timer).toContainText("02");
  await expect(timer).toContainText("29");
  // Their first visit is kept: pretend it was 3 hours ago, and the offer has ended for them.
  await p.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("asr_cd_")) localStorage.setItem(k, String(Date.now() - 3 * 3_600_000));
  });
  await p.reload();
  await expect(p.getByText("This offer has ended.")).toBeVisible();
  // Someone else still gets the full time.
  const other = await browser.newPage();
  await other.goto(`/p/${subAccountId}/evergreen-offer`);
  await expect(other.getByRole("timer")).toContainText("29");
  await other.close();
  await visitor.close();
});
