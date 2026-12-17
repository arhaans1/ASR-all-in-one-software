import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Community Phase 1 (docs/COMMUNITY.md "Design and drafts"): the Learning → Design tab saves the theme as a draft,
// shows "Draft — unpublished changes", and members keep seeing the published portal until Publish.
test("Design: a theme preset is a draft until it's published", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Design");
  await page.goto(`/s/${subAccountId}/learning/design`);
  await expect(page.getByTestId("community-draft-none")).toBeVisible();

  await page.locator('[data-preset="soft-blush"]').click();
  await expect(page.locator('[data-preset="soft-blush"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("theme-preview")).toBeVisible();
  await page.getByTestId("save-theme").click();
  await expect(page.getByTestId("community-draft-badge")).toHaveText("Draft — unpublished changes");
  await expect(page.locator('[data-draft-change="theme"]')).toBeVisible();

  // Not live yet: the saved theme is still empty and the signed-out portal keeps its old colour.
  const [before] = await db<{ theme: unknown }[]>`select theme from portal_settings where portal_id = ${subAccountId}`;
  expect(before?.theme ?? null).toBeNull();
  const visitor = await browser.newContext();
  const anon = await visitor.newPage();
  await anon.goto(`/learn/${subAccountId}`);
  await expect(anon.locator("[data-portal-theme]").first()).not.toHaveAttribute("style", /--brand:\s*#c2416b/i);

  // Publish: live for everyone, and the badge goes.
  await page.getByTestId("publish-all").click();
  await expect(page.getByTestId("community-draft-none")).toBeVisible();
  const [after] = await db<{ theme: { preset: string } | null }[]>`select theme from portal_settings where portal_id = ${subAccountId}`;
  expect(after?.theme?.preset).toBe("soft-blush");
  await anon.reload();
  await expect(anon.locator("[data-portal-theme]").first()).toHaveAttribute("style", /--brand:\s*#c2416b/i);
  await visitor.close();
});
