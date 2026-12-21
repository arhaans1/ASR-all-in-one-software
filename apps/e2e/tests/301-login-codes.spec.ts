import { expect, test, type Browser } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// Passwordless sign-in with a 6-digit code (docs/ARCHITECTURE.md "Sign-in codes"): by email (sent as a sign-in email
// through Resend here), checked on the server, then a normal Supabase session (admin generate_link + verifyOtp against
// fake-auth). The same answer for an address with no account; wrong codes count down; password sign-in stays the
// default. WhatsApp: the sign-in number is saved only through a code, and the login tab answers the same for any number.

const codeEmails = async (email: string) =>
  (await sentTo("resend")).filter((r) => {
    const body = JSON.stringify(r.body);
    return body.toLowerCase().includes(email.toLowerCase()) && body.includes("sign-in code");
  });
const codeIn = (r: { body: Record<string, unknown> }) => /sign-in code: (\d{6})/.exec(JSON.stringify(r.body))?.[1] ?? null;

async function askForEmailCode(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByRole("link", { name: "Email code" }).click();
  await expect(page).toHaveURL(/method=email/);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText("a 6-digit code is on its way")).toBeVisible();
  return page;
}

test("Email code: signs in once with the right code, counts wrong tries, and says the same for an unknown address", async ({ page, browser }) => {
  const { email, agencyId } = await newWorkspace(page, "Codes");

  // Password sign-in is still the default way in.
  const plain = await (await browser.newContext()).newPage();
  await plain.goto("/login");
  await expect(plain.getByLabel("Password")).toBeVisible();
  await expect(plain.getByRole("link", { name: "Password", exact: true })).toHaveAttribute("aria-current", "page");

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

  // Asking again straight away waits for the minute.
  await expect(visitor.getByRole("button", { name: /Resend in \d+s/ })).toBeDisabled();

  const wrong = code === "000000" ? "111111" : "000000";
  await visitor.getByLabel("6-digit code").fill(wrong);
  await expect(visitor.getByText("That code isn't right. 4 tries left.")).toBeVisible();
  await visitor.getByLabel("6-digit code").fill(code);
  await expect(visitor).toHaveURL(new RegExp(`/agency/${agencyId}$`));

  // Another code for the same address has to wait for the minute (the same for every address).
  const soon = await (await browser.newContext()).newPage();
  await soon.goto("/login?method=email");
  await soon.getByLabel("Email").fill(email);
  await soon.getByRole("button", { name: "Email me a code" }).click();
  await expect(soon.getByText(/Please wait \d+ seconds/)).toBeVisible();
});

test("WhatsApp: the sign-in number is checked with a code first, and the login tab answers the same for any number", async ({ page, browser }) => {
  await newWorkspace(page, "WaCodes");
  await page.goto("/account/security");
  const card = page.getByTestId("whatsapp-card");
  await expect(card.getByText("Sign in with WhatsApp")).toBeVisible();
  await card.getByLabel("WhatsApp number").fill("98123 4" + String(Date.now()).slice(-4));
  await card.getByRole("button", { name: "Send code on WhatsApp" }).click();
  // No WhatsApp channel is connected in the e2e run, so the code can't go out, and nothing is saved.
  await expect(card.getByText("WhatsApp couldn't deliver the code just now")).toBeVisible();
  await expect(card.getByText("Off")).toBeVisible();

  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await visitor.goto("/login?method=whatsapp");
  await expect(visitor.getByLabel("Country")).toHaveValue("IN");
  // Fits a phone screen.
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await visitor.getByLabel("WhatsApp number").fill("12345");
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText("Enter a 10-digit Indian mobile number")).toBeVisible();
  const before = (await sentTo("graph")).length;
  await visitor.getByLabel("WhatsApp number").fill("97000 0" + String(Date.now()).slice(-4));
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText("a 6-digit code is on its way on WhatsApp")).toBeVisible();
  await visitor.waitForTimeout(500);
  expect((await sentTo("graph")).length).toBe(before);
});
