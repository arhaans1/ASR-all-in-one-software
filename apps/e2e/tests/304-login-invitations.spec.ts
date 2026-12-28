import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser } from "@playwright/test";
import { runtimeEnv } from "../servers/env";
import { createInviteLink, db, newWorkspace, sentTo, signUp, unique, uniquePhone } from "./helpers";

// Invitations on /login (docs/ARCHITECTURE.md "Invitations on /login"): /login?next=/invite/<token> shows "Accept your
// invitation" with the invited email locked, in every way in (Google keeps next; an email code that works even before the
// person has an account; the password form; "Create a password instead"), and the server takes no other email. Without
// an invitation, open signup is off unless ALLOW_AGENCY_SIGNUP=true: the main e2e app has it on, so a second app
// (the same build, on CLOSED_PORT, without it) shows the closed /login.

const CLOSED_PORT = 3101;
const CLOSED = `http://localhost:${CLOSED_PORT}`;
let closed: ChildProcess | null = null;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const preload = fileURLToPath(new URL("../servers/fetch-preload.mjs", import.meta.url));
  const webDir = fileURLToPath(new URL("../../web", import.meta.url));
  const env: Record<string, string | undefined> = { ...process.env, ...runtimeEnv(preload), PORT: String(CLOSED_PORT), APP_URL: CLOSED };
  delete env.ALLOW_AGENCY_SIGNUP;
  closed = spawn("pnpm", ["exec", "next", "start", "-p", String(CLOSED_PORT)], { cwd: webDir, env: env as NodeJS.ProcessEnv, stdio: "ignore" });
  await expect
    .poll(async () => (await fetch(`${CLOSED}/api/health`).catch(() => null))?.status ?? 0, { timeout: 90_000, intervals: [500] })
    .toBe(200);
});
test.afterAll(() => {
  closed?.kill("SIGTERM");
});

const codeEmails = async (email: string) =>
  (await sentTo("resend")).filter((r) => {
    const body = JSON.stringify(r.body);
    return body.toLowerCase().includes(email.toLowerCase()) && body.includes("sign-in code");
  });
const codeIn = (r: { body: Record<string, unknown> }) => /sign-in code: (\d{6})/.exec(JSON.stringify(r.body))?.[1] ?? null;

async function freshPage(browser: Browser) {
  return (await browser.newContext()).newPage();
}

test("Plain /login: no open signup without ALLOW_AGENCY_SIGNUP, and the server refuses it too", async ({ page, browser }) => {
  const visitor = await freshPage(browser);
  await visitor.goto(`${CLOSED}/login`);
  await expect(visitor.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(visitor.getByLabel("Email ID")).toBeEditable();
  await expect(visitor.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  await expect(visitor.getByText("New here?")).toHaveCount(0);
  await expect(visitor.getByRole("link", { name: "Create a password instead" })).toHaveCount(0);

  // ?mode=signup goes back to /login (keeping next).
  await visitor.goto(`${CLOSED}/login?mode=signup`);
  await expect(visitor).toHaveURL(`${CLOSED}/login`);
  await expect(visitor.getByLabel("Your name")).toHaveCount(0);
  await visitor.goto(`${CLOSED}/login?mode=signup&next=%2Fsettings`);
  await expect(visitor).toHaveURL(`${CLOSED}/login?next=%2Fsettings`);

  // An unknown address asking for a code: an error, no account made, nothing sent.
  const nobody = `${unique("closed-nobody")}@e2e.test`;
  await visitor.goto(`${CLOSED}/login`);
  await visitor.getByLabel("Email ID").fill(nobody);
  await visitor.getByRole("button", { name: "Email me a code" }).click();
  await expect(visitor.getByText("No account found for that email. Double-check for typos or ask your admin for an invite.")).toBeVisible();
  await visitor.waitForTimeout(500);
  expect(await codeEmails(nobody)).toHaveLength(0);
  expect(await db`select 1 from auth.users where lower(email) = ${nobody}`).toHaveLength(0);

  // With an invitation the signup form shows; once the invitation is gone, the server refuses the signup.
  const { subAccountId } = await newWorkspace(page, "Closed");
  const invited = `${unique("closed-invitee")}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, invited);
  await visitor.goto(`${CLOSED}/login?mode=signup&next=${encodeURIComponent(path)}`);
  await expect(visitor.getByRole("heading", { name: "Create a password" })).toBeVisible();
  await db`update invitations set revoked_at = now() where lower(email) = ${invited}`;
  await visitor.getByLabel("Your name").fill("Closed Invitee");
  await visitor.getByLabel("Password").fill("e2e-password-1");
  await visitor.getByRole("button", { name: "Create account" }).click();
  await expect(visitor.getByText("New accounts are made by invitation.")).toBeVisible();
  expect(await db`select 1 from auth.users where lower(email) = ${invited}`).toHaveLength(0);
  // And /login for a used-up invitation says so, still without open signup.
  await visitor.goto(`${CLOSED}/login?next=${encodeURIComponent(path)}`);
  await expect(visitor.getByText("This invitation link has expired or was already used.")).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Create an account" })).toHaveCount(0);
});

test("Invitation /login: the email is locked, and a first-time invitee signs in with an email code and joins", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Joincode");
  const invited = `${unique("first-timer")}@e2e.test`;
  const phone = uniquePhone();
  const path = await createInviteLink(page, subAccountId, invited, phone);
  expect(await db`select 1 from auth.users where lower(email) = ${invited}`).toHaveLength(0);

  // Opening the link signed out lands on its /login (on the closed app too: the invitation is the way in).
  const them = await freshPage(browser);
  await them.goto(`${CLOSED}${path}`);
  await expect(them).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(path)}`));
  await expect(them.getByRole("heading", { name: "Accept your invitation" })).toBeVisible();
  await expect(them.getByText(`Sign in with Google or get a one-time code sent to ${invited} to join Joincode Clinic.`)).toBeVisible();
  const email = them.getByLabel("Email ID");
  await expect(email).toHaveValue(invited);
  await expect(email).not.toBeEditable();
  await expect(them.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  await expect(them.getByRole("link", { name: "Use your password instead" })).toBeVisible();
  await expect(them.getByRole("link", { name: "Create a password instead" })).toBeVisible();
  // Google stays on top and keeps the invitation as where to go next (the invitation page checks Google's email).
  const google = them.getByRole("button", { name: /Continue with Google/ });
  expect((await google.boundingBox())!.y).toBeLessThan((await email.boundingBox())!.y);
  await expect(them.locator("form").filter({ has: google }).locator('input[name="next"]')).toHaveValue(path);

  await them.getByRole("button", { name: "Email me a code" }).click();
  await expect(them.getByText(`A 6-digit code is on its way to ${invited}`)).toBeVisible();
  await expect(them.getByRole("button", { name: "Different email" })).toHaveCount(0);
  await expect.poll(async () => (await codeEmails(invited)).length).toBe(1);
  const code = codeIn((await codeEmails(invited))[0]!)!;
  const [row] = await db<{ purpose: string; user_id: string | null }[]>`select purpose, user_id from login_otps where identifier = ${invited} order by created_at desc limit 1`;
  expect(row).toEqual({ purpose: "invite", user_id: null });

  await them.getByLabel("6-digit code").fill(code);
  await expect(them).toHaveURL(new RegExp(`${path}$`));
  // The account was made for exactly that email, already confirmed.
  expect(await db`select 1 from auth.users u join profiles p on p.id = u.id where lower(u.email) = ${invited}`).toHaveLength(1);
  // The invitation's phone is its sign-in WhatsApp number already, and the page says so before they accept.
  const loginPhone = async () => (await db`select lp.phone from login_phones lp join profiles p on p.id = lp.user_id where lower(p.email) = ${invited}`).map((r) => r.phone);
  expect(await loginPhone()).toEqual([phone]);
  await expect(them.getByTestId("invited-phone")).toContainText(phone.slice(3, 8));
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  expect(await loginPhone()).toEqual([phone]);
});

test("Invitation /login: creating a password takes only the invited email, and the password form is locked too", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Joinpw");
  const invited = `${unique("pw-invitee")}@e2e.test`;
  const phone = uniquePhone();
  const path = await createInviteLink(page, subAccountId, invited, phone);

  const them = await freshPage(browser);
  await them.goto(path);
  await them.getByRole("link", { name: "Create a password instead" }).click();
  await expect(them.getByRole("heading", { name: "Create a password" })).toBeVisible();
  const email = them.getByLabel("Email");
  await expect(email).toHaveValue(invited);
  await expect(email).not.toBeEditable();
  // The number is the invitation's: nothing to type.
  await expect(them.getByLabel("Phone number")).toHaveCount(0);

  // A changed email (the lock taken off in the page) is refused by the server.
  const other = `${unique("someone-else")}@e2e.test`;
  await email.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.readOnly = false;
    input.value = v;
  }, other);
  await them.getByLabel("Your name").fill("Pw Invitee");
  await them.getByLabel("Password").fill("e2e-password-1");
  await them.getByRole("button", { name: "Create account" }).click();
  await expect(them.getByText("This invitation is for a different email address.")).toBeVisible();
  expect(await db`select 1 from auth.users where lower(email) = ${other}`).toHaveLength(0);

  await them.reload();
  await them.getByLabel("Your name").fill("Pw Invitee");
  await them.getByLabel("Password").fill("e2e-password-1");
  await them.getByRole("button", { name: "Create account" }).click();
  await expect(them).toHaveURL(new RegExp(`${path}$`));
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  expect((await db`select lp.phone from login_phones lp join profiles p on p.id = lp.user_id where lower(p.email) = ${invited}`).map((r) => r.phone)).toEqual([phone]);

  // Someone who already has an account: "Use your password instead", with the invited email locked there too.
  const member = `${unique("has-account")}@e2e.test`;
  const memberPage = await freshPage(browser);
  await signUp(memberPage, "Has Account", member);
  await memberPage.context().clearCookies();
  const second = await createInviteLink(page, subAccountId, member);
  await memberPage.goto(`/login?next=${encodeURIComponent(second)}`);
  await memberPage.getByRole("link", { name: "Use your password instead" }).click();
  await expect(memberPage.getByLabel("Email")).toHaveValue(member);
  await expect(memberPage.getByLabel("Email")).not.toBeEditable();
  await memberPage.getByLabel("Password").fill("e2e-password-1");
  await memberPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(memberPage).toHaveURL(new RegExp(`${second}$`));
  await memberPage.getByRole("button", { name: "Accept invitation" }).click();
  await memberPage.waitForURL(new RegExp(`/s/${subAccountId}`));
});
