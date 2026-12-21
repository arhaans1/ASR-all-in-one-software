import { expect, test, type Browser, type Page } from "@playwright/test";
import { totpCode } from "../servers/fake-auth";
import { db, newWorkspace } from "./helpers";

const PASSWORD = "e2e-password-1";

/** Signs in with the password in a fresh browser and returns the page (it may be asked for a code next). */
async function passwordSignIn(browser: Browser, email: string, next = "/") {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/login?method=password${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  return page;
}

const toast = (page: Page, text: string | RegExp) => expect(page.locator("[data-sonner-toast]").filter({ hasText: text })).toBeVisible();

test("Two-step sign-in: turn it on with an authenticator code, sign in with the code, then remove it", async ({ page, browser }) => {
  const { email, subAccountId } = await newWorkspace(page, "TwoStep");
  const [me] = await db<{ id: string }[]>`select id from profiles where email = lower(${email})`;
  const userId = me!.id;

  await page.goto("/account/security");
  await expect(page.getByRole("heading", { name: "Two-step sign-in" })).toBeVisible();
  await expect(page.getByText("Off", { exact: true })).toBeVisible();

  // A set-up that was cancelled doesn't block starting again with the same name.
  await page.getByLabel("Name this device").fill("My phone");
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const secret = (await page.locator("code").textContent())!.trim();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);

  // A wrong code is refused; the right one turns it on.
  await page.getByLabel("2. Enter the 6-digit code it shows").fill("000000");
  await page.getByRole("button", { name: "Turn on" }).click();
  await toast(page, "That code didn't work");
  const code = totpCode(secret);
  await page.getByLabel("2. Enter the 6-digit code it shows").fill(`${code.slice(0, 3)} ${code.slice(3)}`);
  await page.getByRole("button", { name: "Turn on" }).click();
  await toast(page, "Two-step sign-in is on.");
  await expect(page.getByText("On", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "My phone" })).toContainText("added");
  const factors = await db<{ status: string }[]>`select status from auth.mfa_factors where user_id = ${userId}`;
  expect(factors.map((f) => f.status)).toEqual(["verified"]);

  // A second device can't reuse the name.
  await page.getByLabel("Add another device").fill("My phone");
  await page.getByRole("button", { name: "Add authenticator" }).click();
  await toast(page, "You already have an authenticator with that name");

  // Signing in again (right away, in another browser) asks for the code before anything opens.
  const other = await passwordSignIn(browser, email, `/s/${subAccountId}/contacts`);
  await expect(other).toHaveURL(/\/auth\/mfa\?next=/);
  await expect(other.getByRole("heading", { name: "Enter your sign-in code" })).toBeVisible();
  await other.goto("/account/security");
  await expect(other).toHaveURL(/\/auth\/mfa/);
  await other.goto(`/auth/mfa?next=${encodeURIComponent(`/s/${subAccountId}/contacts`)}`);
  await other.getByLabel("Code").fill("123456" === totpCode(secret) ? "654321" : "123456");
  await other.getByRole("button", { name: "Continue" }).click();
  await expect(other.getByText("That code didn't work")).toBeVisible();
  await other.getByLabel("Code").fill(totpCode(secret));
  await other.getByRole("button", { name: "Continue" }).click();
  await expect(other).toHaveURL(new RegExp(`/s/${subAccountId}/contacts`));
  await expect(other.getByRole("heading", { name: "Contacts" })).toBeVisible();

  // Signing out from the code page works too.
  const third = await passwordSignIn(browser, email);
  await expect(third).toHaveURL(/\/auth\/mfa/);
  await third.getByRole("button", { name: "Sign out" }).click();
  await expect(third).toHaveURL(/\/login/);

  // Removing the only authenticator (from the session that entered a code) turns it off again.
  await other.goto("/account/security");
  other.once("dialog", (d) => d.accept());
  await other.getByRole("button", { name: "Remove" }).click();
  await toast(other, "Removed.");
  await expect(other.getByText("Off", { exact: true })).toBeVisible();
  expect((await db`select 1 from auth.mfa_factors where user_id = ${userId} and status = 'verified'`).length).toBe(0);

  // And the next sign-in goes straight in.
  const fourth = await passwordSignIn(browser, email, `/s/${subAccountId}/contacts`);
  await expect(fourth).toHaveURL(new RegExp(`/s/${subAccountId}/contacts`));
});
