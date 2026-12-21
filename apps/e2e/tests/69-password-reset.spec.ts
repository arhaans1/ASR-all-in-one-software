import { expect, test, type Browser, type Page } from "@playwright/test";
import { AUTH_URL } from "../servers/env";
import { totpCode } from "../servers/fake-auth";
import { newWorkspace } from "./helpers";

/** The newest "set a new password" link the fake Supabase made for this email (the email itself isn't sent). */
async function lastLink(email: string) {
  const res = await fetch(`${AUTH_URL}/auth/v1/__last_link?email=${encodeURIComponent(email)}`);
  return ((await res.json()) as { link: string | null }).link;
}

async function askForLink(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  // The code form is the default; "Forgot password?" is in the password form.
  await page.getByRole("link", { name: "Use your password instead" }).click();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByText("If that email has an account, a link to set a new password is on its way.")).toBeVisible();
  return page;
}

async function signIn(browser: Browser, email: string, password: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  return page;
}

async function choosePassword(page: Page, password: string, confirm = password) {
  await page.getByLabel("New password").fill(password);
  await page.getByLabel("Repeat the password").fill(confirm);
  await page.getByRole("button", { name: "Save password and continue" }).click();
}

test("Forgot password: the emailed link sets a new password (once), the old one stops working, and with two-step sign-in on the code comes first", async ({ page, browser }) => {
  const { email, agencyId } = await newWorkspace(page, "Reset");
  // Signed in, an agency owner lands on their agency's dashboard.
  const home = new RegExp(`/agency/${agencyId}$`);

  // Someone without an account gets the same answer, and no link is made.
  const nobody = `nobody-${Date.now()}@e2e.test`;
  await askForLink(browser, nobody);
  expect(await lastLink(nobody)).toBeNull();

  // The link signs the person in on "Set your password".
  const visitor = await askForLink(browser, email);
  const link = (await lastLink(email))!;
  expect(link).toContain("/auth/confirm?next=%2Fauth%2Fset-password&code=");
  await visitor.goto(link);
  await expect(visitor).toHaveURL(/\/auth\/set-password$/);
  await expect(visitor.getByText(`For ${email}.`)).toBeVisible();

  await choosePassword(visitor, "brand-new-pass-1", "brand-new-pass-2");
  await expect(visitor.getByText("The two passwords don't match")).toBeVisible();
  await choosePassword(visitor, "e2e-password-1");
  await expect(visitor.getByText("Choose a password you haven't used before.")).toBeVisible();
  await choosePassword(visitor, "brand-new-pass-1");
  await expect(visitor).toHaveURL(home);

  // The link works once.
  const again = await (await browser.newContext()).newPage();
  await again.goto(link);
  await expect(again).toHaveURL(/\/login\?error=link/);
  await expect(again.getByText("That sign-in link is invalid or has expired.")).toBeVisible();

  // Old password refused, the new one works.
  const old = await signIn(browser, email, "e2e-password-1");
  await expect(old.getByText("Wrong email or password.")).toBeVisible();
  const fresh = await signIn(browser, email, "brand-new-pass-1");
  await expect(fresh).toHaveURL(home);

  // Signed out, the page says to use the link (and where to ask for a new one).
  await again.goto("/auth/set-password");
  await expect(again.getByText("Open this page from the link in your email.")).toBeVisible();
  await expect(again.getByRole("link", { name: "ask for a new one" })).toHaveAttribute("href", "/login?mode=forgot");
  // A link Supabase refused arrives with the reason in the address's #fragment.
  const refused = await (await browser.newContext()).newPage();
  await refused.goto("/auth/set-password#error=access_denied&error_description=Email+link+is+invalid+or+has+expired");
  await expect(refused.getByRole("alert").filter({ hasText: "Email link is invalid or has expired" })).toBeVisible();
  await expect(refused).toHaveURL(/\/auth\/set-password$/);

  // With two-step sign-in on, Supabase wants the authenticator code before the new password.
  await fresh.goto("/account/security");
  await fresh.getByLabel("Name this device").fill("Phone");
  await fresh.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const secret = (await fresh.locator("code").textContent())!.trim();
  await fresh.getByLabel("2. Enter the 6-digit code it shows").fill(totpCode(secret));
  await fresh.getByRole("button", { name: "Turn on" }).click();
  await expect(fresh.getByText("On", { exact: true })).toBeVisible();

  const second = await askForLink(browser, email);
  await second.goto((await lastLink(email))!);
  await expect(second).toHaveURL(/\/auth\/set-password$/);
  await choosePassword(second, "third-pass-123");
  await expect(second).toHaveURL(/\/auth\/mfa\?next=%2Fauth%2Fset-password/);
  await second.getByLabel("Code").fill(totpCode(secret));
  await second.getByRole("button", { name: "Continue" }).click();
  await expect(second).toHaveURL(/\/auth\/set-password$/);
  await choosePassword(second, "third-pass-123");
  await expect(second).toHaveURL(home);

  const third = await signIn(browser, email, "third-pass-123");
  await expect(third).toHaveURL(/\/auth\/mfa/);
});
