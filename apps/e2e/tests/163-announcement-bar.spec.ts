import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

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
  await visitor.reload();
  await expect(bar.getByText("Diwali sale: 30% off ends soon")).toBeVisible();
  await expect(bar.locator("[data-bar-timer]")).toHaveCount(0);
  await visitor.close();
});
