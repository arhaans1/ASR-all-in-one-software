import { expect, test, type Browser } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// Passwordless sign-in with a 6-digit code (docs/ARCHITECTURE.md "Sign-in codes"): by email (sent as a sign-in email
// through Resend here), checked on the server, then a normal Supabase session (admin generate_link + verifyOtp against
// fake-auth). /login: Google on top, then the email code form; a sign-in link and the password form are links below.
// The same answer for an address with no account; wrong codes count down. WhatsApp codes stay hidden and refused until
// OTP_WHATSAPP_CHANNEL_ID is set, which the e2e run doesn't (core tests cover the switch).

const codeEmails = async (email: string) =>
  (await sentTo("resend")).filter((r) => {
    const body = JSON.stringify(r.body);
    return body.toLowerCase().includes(email.toLowerCase()) && body.includes("sign-in code");
  });
const codeIn = (r: { body: Record<string, unknown> }) => /sign-in code: (\d{6})/.exec(JSON.stringify(r.body))?.[1] ?? null;

async function askForEmailCode(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("Email ID").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText("a 6-digit code is on its way")).toBeVisible();
  return page;
}

test("Email code: signs in once with the right code, counts wrong tries, and says the same for an unknown address", async ({ page, browser }) => {
  const { email, agencyId } = await newWorkspace(page, "Codes");

  // The default: Google on top, then "Email ID" and a code; a sign-in link and the password form are below.
  const plain = await (await browser.newContext()).newPage();
  await plain.goto("/login");
  const google = plain.getByRole("button", { name: /Continue with Google/ });
  const emailId = plain.getByLabel("Email ID");
  await expect(google).toBeVisible();
  await expect(emailId).toBeVisible();
  expect((await google.boundingBox())!.y).toBeLessThan((await emailId.boundingBox())!.y);
  await expect(plain.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(plain.getByLabel("Password")).toHaveCount(0);
  await expect(plain.getByRole("link", { name: "Send a sign-in link" })).toBeVisible();
  await expect(plain.getByRole("link", { name: "Create an account" })).toBeVisible();
  await plain.getByRole("link", { name: "Use your password instead" }).click();
  await expect(plain).toHaveURL(/method=password/);
  await expect(plain.getByLabel("Password")).toBeVisible();
  await expect(plain.getByRole("link", { name: "Forgot password?" })).toBeVisible();
  await plain.getByRole("link", { name: "Sign in with an email code instead" }).click();
  await expect(plain.getByLabel("Email ID")).toBeVisible();
  await plain.getByRole("link", { name: "Send a sign-in link" }).click();
  await expect(plain.getByRole("heading", { name: "Sign in with an email link" })).toBeVisible();
  await plain.goto("/login");
  await plain.getByRole("link", { name: "Create an account" }).click();
  await expect(plain.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(plain.getByLabel("Your name")).toBeVisible();

  // Nobody: the same answer, and nothing is sent.
  const nobody = `${unique("nobody")}@e2e.test`;
  await askForEmailCode(browser, nobody);
  await page.waitForTimeout(500);
  expect(await codeEmails(nobody)).toHaveLength(0);

  const visitor = await askForEmailCode(browser, email.toUpperCase());
  await expect.poll(async () => (await codeEmails(email)).length).toBe(1);
  const code = codeIn((await codeEmails(email))[0]!)!;
  expect(code).toMatch(/^\d{6}$/);
  // Only a hash is kept.
  const [row] = await db<{ code_hash: string; identifier: string }[]>`select code_hash, identifier from login_otps where identifier = ${email.toLowerCase()} order by created_at desc limit 1`;
  expect(row!.identifier).toBe(email.toLowerCase());
  expect(row!.code_hash).not.toContain(code);

  // Asking again straight away waits for the minute; the other ways in stay below the code.
  await expect(visitor.getByRole("button", { name: /Resend in \d+s/ })).toBeDisabled();
  await expect(visitor.getByRole("link", { name: "Send a sign-in link" })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Use your password instead" })).toBeVisible();

  const wrong = code === "000000" ? "111111" : "000000";
  await visitor.getByLabel("6-digit code").fill(wrong);
  await expect(visitor.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  await visitor.getByLabel("6-digit code").fill(code);
  await expect(visitor).toHaveURL(new RegExp(`/agency/${agencyId}$`));

  // Another code for the same address has to wait for the minute (the same for every address).
  const soon = await (await browser.newContext()).newPage();
  await soon.goto("/login");
  await soon.getByLabel("Email ID").fill(email);
  await soon.getByRole("button", { name: "Email me a code" }).click();
  await expect(soon.getByText(/Please wait \d+ seconds/)).toBeVisible();
});

test("WhatsApp codes stay hidden while OTP_WHATSAPP_CHANNEL_ID isn't set", async ({ page, browser }) => {
  await newWorkspace(page, "WaCodes");
  // No WhatsApp sign-in number section under Sign-in & security.
  await page.goto("/account/security");
  await expect(page.getByRole("heading", { name: "Sign-in & security" })).toBeVisible();
  await expect(page.getByTestId("whatsapp-card")).toHaveCount(0);
  await expect(page.getByText("Sign in with WhatsApp")).toHaveCount(0);

  // /login offers only the email code, at 390px too; asking for WhatsApp by address shows the email code form.
  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  for (const path of ["/login", "/login?method=whatsapp"]) {
    await visitor.goto(path);
    await expect(visitor.getByLabel("Email ID")).toBeVisible();
    await expect(visitor.getByRole("link", { name: "WhatsApp" })).toHaveCount(0);
    await expect(visitor.getByLabel("WhatsApp number")).toHaveCount(0);
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});
