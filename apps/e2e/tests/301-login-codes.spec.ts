import { expect, test, type Page } from "@playwright/test";
import { R2_APP_URL } from "../servers/env";
import { db, newWorkspace, sentTo, unique, uniquePhone } from "./helpers";

// Passwordless sign-in with a 6-digit code (docs/ARCHITECTURE.md "Sign-in codes"): by email (sent as a sign-in email
// through Resend here), checked on the server, then a normal Supabase session (admin generate_link + verifyOtp against
// fake-auth). /login: Google on top, then the email code form; a sign-in link and the password form are links below.
// An address or number with no account gets an error and stays on the first step; wrong codes count down. WhatsApp codes
// stay hidden and refused until OTP_WHATSAPP_CHANNEL_ID is set, which only the app with R2 has.

const codeEmails = async (email: string) =>
  (await sentTo("resend")).filter((r) => {
    const body = JSON.stringify(r.body);
    return body.toLowerCase().includes(email.toLowerCase()) && body.includes("sign-in code");
  });
const codeIn = (r: { body: Record<string, unknown> }) => /sign-in code: (\d{6})/.exec(JSON.stringify(r.body))?.[1] ?? null;

const fitsPhone = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test("Email code: signs in once with the right code, counts wrong tries, and refuses an unknown address", async ({ page, browser }) => {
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

  // Nobody: an error on the same step (computer and phone), and nothing is sent.
  const nobody = `${unique("nobody")}@e2e.test`;
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/login");
  await visitor.getByLabel("Email ID").fill(nobody);
  await visitor.getByRole("button", { name: "Email me a code" }).click();
  const refused = visitor.getByText("No account found for that email. Double-check for typos or ask your admin for an invite.");
  await expect(refused).toBeVisible();
  await expect(visitor.getByLabel("Email ID")).toHaveValue(nobody);
  await expect(visitor.getByLabel("6-digit code")).toHaveCount(0);
  await shot(visitor, "login-no-email");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await fitsPhone(visitor);
  await shot(visitor, "login-no-email-390");
  expect(await codeEmails(nobody)).toHaveLength(0);
  // Asked again, the limits answer first; correcting the typo clears both the error and the wait.
  await visitor.getByRole("button", { name: "Email me a code" }).click();
  await expect(visitor.getByText(/Please wait \d+ seconds/)).toBeVisible();
  await expect(visitor.getByRole("button", { name: /Wait \d+s/ })).toBeDisabled();
  await visitor.getByLabel("Email ID").fill(email.toUpperCase());
  await expect(visitor.getByText(/Please wait \d+ seconds/)).toHaveCount(0);
  await visitor.getByRole("button", { name: "Email me a code" }).click();
  await expect(visitor.getByText(`A 6-digit code is on its way to ${email.toLowerCase()}`)).toBeVisible();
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

test("Sign-in link: an unknown address gets an error, an account gets its link", async ({ page, browser }) => {
  const { email } = await newWorkspace(page, "Links");
  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await visitor.goto("/login?mode=link");
  await visitor.getByLabel("Email").fill(`${unique("nobody")}@e2e.test`);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(visitor.getByText("No account found for that email. Double-check for typos or ask your admin for an invite.")).toBeVisible();
  await expect(visitor.getByText("on its way")).toHaveCount(0);
  await fitsPhone(visitor);
  await shot(visitor, "login-no-link-390");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(visitor.getByText("A sign-in link is on its way.")).toBeVisible();
});

test("WhatsApp code: a number nobody saved gets an error on the same step, a saved one gets its code", async ({ page, browser }) => {
  const { email } = await newWorkspace(page, "WaUnknown");
  const phone = uniquePhone();
  await db`insert into login_phones (user_id, phone) select id, ${phone} from profiles where lower(email) = ${email.toLowerCase()} on conflict (user_id) do update set phone = excluded.phone`;
  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await visitor.goto(`${R2_APP_URL}/login?method=whatsapp`);
  await visitor.getByLabel("WhatsApp number").fill(uniquePhone());
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText("No account is linked to this WhatsApp number. Sign in with your email first, then add your number in My profile.")).toBeVisible();
  await expect(visitor.getByLabel("6-digit code")).toHaveCount(0);
  await fitsPhone(visitor);
  await shot(visitor, "login-no-whatsapp-390");
  await visitor.setViewportSize({ width: 1280, height: 800 });
  await shot(visitor, "login-no-whatsapp");
  await visitor.getByLabel("WhatsApp number").fill(phone);
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText(`A 6-digit code is on its way to ${phone} on WhatsApp`)).toBeVisible();
  await expect(visitor.getByLabel("6-digit code")).toBeVisible();
});

test("One phone number: saved in My profile it gets the WhatsApp codes, a new one replaces it, and someone else's is refused", async ({ page, browser }) => {
  const taken = uniquePhone();
  const other = await (await browser.newContext()).newPage();
  const { email: otherEmail } = await newWorkspace(other, "PhoneOther");
  await db`insert into login_phones (user_id, phone) select id, ${taken} from profiles where lower(email) = ${otherEmail.toLowerCase()} on conflict (user_id) do update set phone = excluded.phone`;

  const { email } = await newWorkspace(page, "PhoneOne");
  const mine = () => db`select lp.phone, u.prefs ->> 'phone' as team from profiles p left join login_phones lp on lp.user_id = p.id left join user_preferences u on u.user_id = p.id where lower(p.email) = ${email.toLowerCase()}`.then((r) => ({ ...r[0] }));
  // Saved for the team only, the old way.
  const old = uniquePhone();
  await db`delete from login_phones where user_id = (select id from profiles where lower(email) = ${email.toLowerCase()})`;
  await db`update user_preferences set prefs = prefs || jsonb_build_object('phone', ${old.slice(3)}::text) where user_id = (select id from profiles where lower(email) = ${email.toLowerCase()})`;

  // The app with WhatsApp codes on, signed in there with the password, on a phone's screen.
  const me = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await me.goto(`${R2_APP_URL}/login?method=password`);
  await me.getByLabel("Email").fill(email);
  await me.getByLabel("Password").fill("e2e-password-1");
  await me.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(me).not.toHaveURL(/\/login/);
  await me.goto(`${R2_APP_URL}/account`);
  const field = me.getByLabel("Phone number");
  await expect(field).toHaveValue(old);
  await expect(me.getByText("Not linked to WhatsApp sign-in yet.")).toBeVisible();
  await fitsPhone(me);
  await shot(me, "my-profile-phone-390");
  await me.getByRole("button", { name: "Save profile" }).click();
  await expect(me.getByText("Not linked to WhatsApp sign-in yet.")).toHaveCount(0);
  expect(await mine()).toEqual({ phone: old, team: old });

  await field.fill(taken);
  await me.getByRole("button", { name: "Save profile" }).click();
  await expect(me.getByText("This phone number is already used for sign-in by another account.")).toBeVisible();
  expect(await mine()).toEqual({ phone: old, team: old });
  const next = uniquePhone();
  await field.fill(next);
  await me.getByRole("button", { name: "Save profile" }).click();
  await expect.poll(mine).toEqual({ phone: next, team: next });

  // Sign-in & security has no number of its own any more.
  await me.goto(`${R2_APP_URL}/account/security`);
  await expect(me.getByRole("heading", { name: "Sign-in & security" })).toBeVisible();
  await expect(me.getByLabel("WhatsApp number")).toHaveCount(0);
  await expect(me.getByTestId("whatsapp-card")).toHaveCount(0);

  // /login: the new number gets a code, the old one no longer does.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${R2_APP_URL}/login?method=whatsapp`);
  await expect(visitor.getByText("The phone number saved under My profile.")).toBeVisible();
  await visitor.getByLabel("WhatsApp number").fill(old);
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText("then add your number in My profile.")).toBeVisible();
  await visitor.getByLabel("WhatsApp number").fill(next);
  await visitor.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(visitor.getByText(`A 6-digit code is on its way to ${next} on WhatsApp`)).toBeVisible();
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

test("Open signup needs a phone number: it becomes the sign-in WhatsApp number, and another account can't take it", async ({ browser }) => {
  const phone = uniquePhone();
  const signup = async (email: string, typed: string) => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.goto("/login?mode=signup");
    await page.getByLabel("Your name").fill("Phone Person");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("e2e-password-1");
    if (typed) await page.getByLabel("Phone number").fill(typed);
    await page.getByRole("button", { name: "Create account" }).click();
    return page;
  };
  const phones = async (email: string) => (await db`select lp.phone, u.prefs ->> 'phone' as profile from login_phones lp join profiles p on p.id = lp.user_id left join user_preferences u on u.user_id = p.id where lower(p.email) = ${email}`).map((r) => ({ ...r }));
  const first = `${unique("phone-first")}@e2e.test`;

  // Without one the browser stops the form; the country starts as India, and the page fits a phone.
  const page = await signup(first, "");
  expect(await page.getByLabel("Phone number").evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
  await expect(page.getByLabel("Country")).toHaveValue("IN");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Typed the Indian way, without the country code.
  await page.getByLabel("Phone number").fill(`0${phone.slice(3)}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  expect(await phones(first)).toEqual([{ phone, profile: phone }]);

  const second = `${unique("phone-second")}@e2e.test`;
  const other = await signup(second, phone);
  await expect(other.getByText("This phone number is already used for sign-in by another account.")).toBeVisible();
  expect(await db`select 1 from auth.users where lower(email) = ${second}`).toHaveLength(0);
});
