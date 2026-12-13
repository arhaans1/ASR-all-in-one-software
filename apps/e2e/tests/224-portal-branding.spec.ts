import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Portal branding, Phase 3 (docs/COURSES.md "Portal branding"): the Branding tab's fields and live preview, one Save,
// and the portal showing the look signed out (sign-in page, theme, link preview) and signed in (member and team names).
test("Branding sets the portal's name, colours, theme, images and words", async ({ page, context, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Brand");
  await page.goto(`/s/${subAccountId}/learning/branding`);

  // The preview follows the form before saving.
  await page.getByLabel("Portal name").fill("Glow Academy");
  await expect(page.getByTestId("preview-name-light")).toHaveText("Glow Academy");
  await expect(page.getByTestId("preview-name-dark")).toHaveText("Glow Academy");
  await page.getByLabel("Tagline").fill("Skin care, made simple");
  await page.getByLabel("Cover").fill("https://images.example.com/cover.png");
  await page.getByLabel("Link preview image").fill("https://images.example.com/share.png");
  await page.getByLabel("Use my own colour").first().check();
  await page.getByLabel("Brand colour").fill("#aa00ff");
  await page.getByLabel("Theme").selectOption("dark");
  await page.getByLabel("Font").selectOption("Poppins");
  await page.getByLabel("What you call members").fill("Students");
  await page.getByLabel("What you call your team").fill("Coaches");
  await page.getByLabel("Welcome message").fill("Welcome, {first_name}!");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText("Saved. The portal shows your branding now.")).toBeVisible();

  // Saved: it's all there after a reload.
  await page.reload();
  await expect(page.getByLabel("Portal name")).toHaveValue("Glow Academy");
  await expect(page.getByLabel("Brand colour")).toHaveValue("#aa00ff");
  await expect(page.getByLabel("Theme")).toHaveValue("dark");
  await expect(page.getByLabel("What you call members")).toHaveValue("Students");

  // A bad image address is refused with a message.
  await page.getByLabel("Sign-in background").fill("http://images.example.com/bg.png");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText(/must be an https:\/\/ image address|valid URL/i).first()).toBeVisible();

  // Signed out: the sign-in page in the portal's name, tagline, cover and dark theme, and its link preview.
  const visitor = await browser.newContext();
  const anon = await visitor.newPage();
  await anon.goto(`/learn/${subAccountId}`);
  await expect(anon.getByRole("heading", { name: "Sign in to Glow Academy" })).toBeVisible();
  await expect(anon.getByText("Skin care, made simple")).toBeVisible();
  await expect(anon.getByTestId("portal-cover")).toHaveAttribute("src", "https://images.example.com/cover.png");
  await expect(anon.locator('[data-portal-theme="dark"]')).toHaveCount(1);
  await expect(anon.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://images.example.com/share.png");
  await expect(anon).toHaveTitle(/Glow Academy/);
  await visitor.close();

  // Signed in (the team's own portal): the members' name and the welcome message.
  await page.goto(`/s/${subAccountId}/learning`);
  const [portal] = await Promise.all([context.waitForEvent("page"), page.getByTestId("open-member-portal").click()]);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(portal.getByRole("link", { name: "Students" })).toBeVisible();
  await expect(portal.getByTestId("portal-welcome")).toContainText("Welcome, ");
  // The words are used across the portal: the members page and its search.
  await portal.getByRole("link", { name: "Students" }).first().click();
  await expect(portal.getByRole("heading", { level: 1 })).toContainText("Students");
  await expect(portal.getByLabel("Search students")).toBeVisible();
  await portal.close();
});
