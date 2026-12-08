import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("pages: Google fonts sets Google fonts for headings and text, saved and shown on the page", async ({ page }) => {
  // Keep the run offline: the font stylesheets are answered here (the page shows the fallback font meanwhile).
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  const { subAccountId } = await newWorkspace(page, "Fonts");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Fonts page");
  await dialog.getByLabel("Web address").fill("fonts-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Typography check", body: "Body copy." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Google fonts" }).click();
  const fonts = page.getByRole("dialog", { name: "Page fonts" });
  await fonts.getByLabel("Headings").fill("Playfair Display");
  await fonts.getByLabel("Text, buttons and forms").fill("Poppins;");
  // Only letters, digits and spaces are kept.
  await expect(fonts.getByLabel("Text, buttons and forms")).toHaveValue("Poppins");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Playfair Display / Poppins" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect
    .poll(async () => (await db<{ theme: Record<string, string> }[]>`select content->'theme' as theme from pages where id = ${pageId}`)[0]!.theme)
    .toMatchObject({ headingFont: "Playfair Display", bodyFont: "Poppins" });

  // The editor's canvas already uses them.
  const heading = page.getByRole("heading", { name: "Typography check" });
  await expect(heading).toHaveCSS("font-family", /Playfair Display/);

  // The preview (same renderer as the live page) loads the stylesheets and uses the fonts.
  await page.goto(`/preview/${subAccountId}/${pageId}`);
  await expect(page.locator('link[href*="fonts.googleapis.com/css2?family=Playfair+Display"]')).toHaveCount(1);
  await expect(page.locator('link[href*="fonts.googleapis.com/css2?family=Poppins"]')).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Typography check" })).toHaveCSS("font-family", /Playfair Display/);
  await expect(page.getByText("Body copy.")).toHaveCSS("font-family", /Poppins/);

  // Clearing a box goes back to the Modern font.
  await page.goto(`/s/${subAccountId}/pages/${pageId}`);
  await page.getByRole("button", { name: "Playfair Display / Poppins" }).click();
  await page.getByRole("dialog", { name: "Page fonts" }).getByLabel("Text, buttons and forms").fill("");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await db<{ theme: Record<string, string> }[]>`select content->'theme' as theme from pages where id = ${pageId}`)[0]!.theme)
    .not.toHaveProperty("bodyFont");
});
