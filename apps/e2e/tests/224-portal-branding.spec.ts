import { expect, test } from "@playwright/test";
import { newWorkspace, openMemberPortal } from "./helpers";

// Portal branding, Phase 3 (docs/COURSES.md "Portal branding"): the Branding tab's fields and live preview, one Save,
// and the portal showing the look signed out (sign-in page, colours, link preview) and signed in (member and team names).
// Community Phase 1: one custom theme per portal (docs/PORTAL-THEME.md), so the Branding tab has no Theme choice and
// one preview; the brand colour becomes the theme's primary colour.
test("Branding sets the portal's name, colours, images and words", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Brand");
  await page.goto(`/s/${subAccountId}/learning/branding`);

  // The preview follows the form before saving.
  await page.getByLabel("Portal name").fill("Glow Academy");
  await expect(page.getByTestId("preview-name")).toHaveText("Glow Academy");
  // No light / dark choice anywhere.
  await expect(page.getByLabel("Theme", { exact: true })).toHaveCount(0);
  await page.getByLabel("Tagline").fill("Skin care, made simple");
  await page.getByLabel("Cover").fill("https://images.example.com/cover.png");
  await page.getByLabel("Link preview image").fill("https://images.example.com/share.png");
  await page.getByLabel("Use my own colour").first().check();
  await page.getByLabel("Brand colour").fill("#aa00ff");
  await page.getByLabel("Font").selectOption("Poppins");
  await page.getByLabel("What you call members").fill("Students");
  await page.getByLabel("What you call your team").fill("Coaches");
  await page.getByLabel("Welcome message").fill("Welcome, {first_name}!");
  await page.locator("#brand-welcomeBannerUrl").fill("https://images.example.com/welcome.png");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText("Saved. The portal shows your branding now.")).toBeVisible();

  // Saved: it's all there after a reload.
  await page.reload();
  await expect(page.getByLabel("Portal name")).toHaveValue("Glow Academy");
  await expect(page.getByLabel("Brand colour")).toHaveValue("#aa00ff");
  await expect(page.getByLabel("What you call members")).toHaveValue("Students");

  // A bad image address is refused with a message.
  await page.getByLabel("Sign-in background").fill("http://images.example.com/bg.png");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText(/must be an https:\/\/ image address|valid URL/i).first()).toBeVisible();

  // Signed out: the sign-in page in the portal's name, tagline, cover and brand colour, and its link preview.
  const visitor = await browser.newContext();
  const anon = await visitor.newPage();
  await anon.goto(`/learn/${subAccountId}`);
  await expect(anon.getByRole("heading", { name: "Sign in to Glow Academy" })).toBeVisible();
  await expect(anon.getByText("Skin care, made simple")).toBeVisible();
  await expect(anon.getByTestId("portal-cover")).toHaveAttribute("src", "https://images.example.com/cover.png");
  const themed = anon.locator("[data-portal-theme]").first();
  await expect(themed).toHaveAttribute("style", /--brand:\s*#aa00ff/i);
  await expect(anon.locator("[data-portal-dark]")).toHaveCount(0);
  await expect(anon.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://images.example.com/share.png");
  await expect(anon).toHaveTitle(/Glow Academy/);
  await visitor.close();

  // Signed in (the team's own portal): the members' name and the welcome message.
  await page.goto(`/s/${subAccountId}/learning`);
  const portal = await openMemberPortal(page);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(portal.getByRole("link", { name: "Students" })).toBeVisible();
  await expect(portal.getByTestId("portal-welcome")).toContainText("Welcome, ");
  // The welcome banner is shown whole, never cropped to a fixed shape (live test: a 16:9 image lost its corner labels).
  const banner = portal.getByTestId("portal-welcome-banner");
  await expect(banner).toHaveAttribute("src", "https://images.example.com/welcome.png");
  await expect(banner).toHaveCSS("object-fit", "contain");
  await expect(banner).toHaveCSS("aspect-ratio", "auto");
  // The words are used across the portal: the members page and its search.
  await portal.getByRole("link", { name: "Students" }).first().click();
  await expect(portal.getByRole("heading", { level: 1 })).toContainText("Students");
  await expect(portal.getByLabel("Search students")).toBeVisible();
  await portal.close();
});
