import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Countdown: when time is up": show a message, hide the section, or send the visitor to another page.
test("pages: a countdown whose time is up hides itself or sends visitors to another page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "CountdownEnd");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Launch offer");
  await dialog.getByLabel("Web address").fill("launch-offer");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const past = new Date(Date.now() - 3_600_000).toISOString();
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([
    { id: "t1", type: "text", heading: "Launch offer", body: "Hello." },
    { id: "c1", type: "countdown", heading: "Offer ends in", endsAt: past, expiredText: "The offer has ended.", ctaLabel: "Buy now", ctaHref: "#contact" },
  ])}::jsonb) where id = ${pageId}`;
  await page.reload();

  // The editor still shows the message, with what happens live.
  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Offer ends in") });
  await expect(section.getByText("The offer has ended.")).toBeVisible();
  await section.getByRole("button", { name: /settings|Links, images & items/ }).first().click();
  const sheet = page.getByRole("dialog", { name: "Countdown settings" });
  await sheet.getByLabel("When time is up", { exact: true }).selectOption("hide");
  await expect(section.getByText("On the live page this section disappears now.")).toBeVisible();
  await page.keyboard.press("Escape");
  await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    return (row!.content.sections as { id: string; onExpire?: string }[]).find((s) => s.id === "c1")?.onExpire === "hide";
  }, "the saved choice");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // Hidden: heading, timer and button all gone once the browser sees the time is up.
  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/launch-offer`);
  await expect(visitor.getByRole("heading", { name: "Launch offer" })).toBeVisible();
  await expect(visitor.locator("[data-countdown-section]")).toHaveCount(0);
  await expect(visitor.getByText("The offer has ended.")).toHaveCount(0);

  // Go to another page: visitors land on it.
  await section.getByRole("button", { name: /settings|Links, images & items/ }).first().click();
  await sheet.getByLabel("When time is up", { exact: true }).selectOption("redirect");
  await sheet.getByLabel("Page to go to").fill("/p/" + subAccountId + "/launch-offer-closed");
  await expect(section.getByText(`On the live page visitors go to /p/${subAccountId}/launch-offer-closed now.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    return (row!.content.sections as { id: string; expireHref?: string }[]).find((s) => s.id === "c1")?.expireHref?.endsWith("launch-offer-closed");
  }, "the saved link");
  await page.getByRole("button", { name: "Update live page", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  await visitor.goto(`/p/${subAccountId}/launch-offer`);
  await visitor.waitForURL(/launch-offer-closed/);
  await visitor.close();
});
