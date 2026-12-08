import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Section backgrounds": each section can have its own background; text and buttons follow it.
test("pages: a section on the brand colour and one on dark, on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Backgrounds");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Colours");
  await dialog.getByLabel("Web address").fill("colours-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(jsonb_set(content, '{theme,primaryColor}', '"#1f6feb"'::jsonb), '{sections}', ${db.json([
    { id: "t1", type: "text", heading: "On the brand colour", body: "Bold." },
    { id: "t2", type: "text", heading: "On dark", body: "Night." },
    { id: "t3", type: "text", heading: "Plain", body: "Usual." },
  ])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (heading: string) => page.locator("div.group\\/section").filter({ has: page.getByRole("heading", { name: heading }) });
  await section("On the brand colour").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: "Text settings" }).getByLabel("Background").selectOption({ label: "Brand colour" });
  await page.keyboard.press("Escape");
  await section("On dark").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: "Text settings" }).getByLabel("Background").selectOption({ label: "Dark" });
  await page.keyboard.press("Escape");
  // The editor shows it straight away.
  await expect(section("On dark").locator("[data-tone=dark]")).toHaveCSS("background-color", "rgb(11, 11, 16)");

  await eventually(async () => {
    const [row] = await db`select content -> 'sections' as s from pages where id = ${pageId}`;
    const s = row!.s as { tone?: string }[];
    return s[0]?.tone === "brand" && s[1]?.tone === "dark" && s[2]?.tone === undefined ? true : undefined;
  }, "the backgrounds saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/colours-page`);
  const brand = visitor.locator("[data-tone=brand]");
  await expect(brand).toHaveCSS("background-color", "rgb(31, 111, 235)");
  await expect(brand).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(brand.getByRole("heading", { name: "On the brand colour" })).toBeVisible();
  await expect(visitor.locator("[data-tone=dark]")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(visitor.locator("[data-tone]")).toHaveCount(2);
  await visitor.close();
});
