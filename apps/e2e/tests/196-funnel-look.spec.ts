import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Funnel look": the Settings tab's card sets the colour, style and fonts on every section page at once.
test("funnel look: Apply to all pages sets the colour, style and fonts on every page", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Look");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Brand funnel");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelId = /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.getByRole("navigation", { name: "Funnel sections" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByText("Funnel look", { exact: true })).toBeVisible();
  await page.locator("#look-color").fill("#aa3366");
  await page.locator("#look-style").selectOption("dark");
  await page.locator("#look-heading").fill("Playfair Display");
  await page.locator("#look-body").fill("Poppins");
  await page.getByRole("button", { name: "Apply to all pages" }).click();
  await expect(page.getByText(/Look set on \d+ page/).first()).toBeVisible();

  const themes = await db<{ theme: Record<string, string> }[]>`
    select p.content->'theme' as theme from funnel_steps s join pages p on p.id = s.page_id
    where s.funnel_id = ${funnelId} and p.content->>'html' is null`;
  expect(themes.length).toBeGreaterThan(1);
  for (const { theme } of themes) expect(theme).toMatchObject({ primaryColor: "#aa3366", style: "dark", headingFont: "Playfair Display", bodyFont: "Poppins" });

  // The form starts from the pages' look; clearing a font box goes back to Modern / Classic.
  await page.reload();
  await expect(page.locator("#look-heading")).toHaveValue("Playfair Display");
  await page.locator("#look-heading").fill("");
  await page.getByRole("button", { name: "Apply to all pages" }).click();
  await expect(page.getByText(/Look set on \d+ page/).first()).toBeVisible();
  const after = await db<{ theme: Record<string, string> }[]>`
    select p.content->'theme' as theme from funnel_steps s join pages p on p.id = s.page_id where s.funnel_id = ${funnelId} and p.content->>'html' is null`;
  for (const { theme } of after) {
    expect(theme).not.toHaveProperty("headingFont");
    expect(theme).toMatchObject({ bodyFont: "Poppins" });
  }
});
