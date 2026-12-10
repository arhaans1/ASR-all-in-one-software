import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Show on phones or computers": a section can be left out of the live page on phones or computers.
test("pages: a section shown on computers only, another on phones only", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Visibility");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Devices");
  await dialog.getByLabel("Web address").fill("devices-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([
    { id: "t1", type: "text", heading: "Big screen text", body: "For computers." },
    { id: "t2", type: "text", heading: "Small screen text", body: "For phones." },
    { id: "t3", type: "text", heading: "Everyone text", body: "For all." },
  ])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (heading: string) => page.locator("div.group\\/section").filter({ has: page.getByRole("heading", { name: heading }) });
  await section("Big screen text").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: "Text settings" }).getByLabel("Show on").selectOption({ label: "Computers only" });
  await page.keyboard.press("Escape");
  await section("Small screen text").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: "Text settings" }).getByLabel("Show on").selectOption({ label: "Phones only" });
  await page.keyboard.press("Escape");
  // The editor still shows them, marked.
  await expect(section("Big screen text").locator("[data-device-badge]")).toHaveText("Computers only");
  await expect(section("Small screen text").locator("[data-device-badge]")).toHaveText("Phones only");
  await expect(section("Everyone text").locator("[data-device-badge]")).toHaveCount(0);

  await eventually(async () => {
    const [row] = await db`select content -> 'sections' as s from pages where id = ${pageId}`;
    const s = row!.s as { id: string; hideOn?: string }[];
    return s[0]?.hideOn === "mobile" && s[1]?.hideOn === "desktop" && s[2]?.hideOn === undefined ? true : undefined;
  }, "the visibility saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await desktop.goto(`/p/${subAccountId}/devices-page`);
  await expect(desktop.getByRole("heading", { name: "Big screen text" })).toBeVisible();
  await expect(desktop.getByRole("heading", { name: "Small screen text" })).toBeHidden();
  await expect(desktop.getByRole("heading", { name: "Everyone text" })).toBeVisible();
  await desktop.close();

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`/p/${subAccountId}/devices-page`);
  await expect(phone.getByRole("heading", { name: "Small screen text" })).toBeVisible();
  await expect(phone.getByRole("heading", { name: "Big screen text" })).toBeHidden();
  await expect(phone.getByRole("heading", { name: "Everyone text" })).toBeVisible();
  await phone.close();
});
