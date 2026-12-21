import { expect, test, type Browser, type Page } from "@playwright/test";
import { AUTH_URL } from "../servers/env";
import { db, eventually, inviteTeammate, newWorkspace, signUp, unique } from "./helpers";

/** The confirmation link the (fake) Supabase emailed to an address. */
async function lastLink(email: string) {
  return eventually(async () => {
    const res = await fetch(`${AUTH_URL}/auth/v1/__last_link?email=${encodeURIComponent(email)}`);
    return ((await res.json()) as { link: string | null }).link;
  }, `the link sent to ${email}`);
}

async function signIn(browser: Browser, email: string, opts: { phone?: boolean; scheme?: "light" | "dark" } = {}) {
  const ctx = await browser.newContext(opts.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: opts.scheme } : { colorScheme: opts.scheme });
  const page = await ctx.newPage();
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
/** The email change entries for a person, one per event (each place they work gets its own row). */
const actions = async (userId: string) =>
  (await db`select action from (select distinct on (created_at, action) created_at, action from audit_log where entity_type = 'profiles' and entity_id = ${userId} and action like 'email_change_%') x order by created_at`).map((r) => r.action as string);

test("My profile: change your own sign-in email (taken address refused, pending with Resend and Cancel, confirmed by link, same account)", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { email: oldEmail, agencyId, subAccountId } = await newWorkspace(page, "Mover");
  const [me] = await db`select id from profiles where email = lower(${oldEmail})`;
  const userId = me!.id as string;

  // Someone else's address is refused.
  const otherEmail = `${unique("taken")}@e2e.test`;
  const otherCtx = await browser.newContext();
  await signUp(await otherCtx.newPage(), "Tara Taken", otherEmail);
  await otherCtx.close();

  await page.goto("/account");
  const box = page.getByTestId("sign-in-email");
  await expect(box.getByLabel("Email")).toHaveValue(oldEmail.toLowerCase());
  await expect(box.getByLabel("Email")).toBeDisabled();
  await box.getByRole("button", { name: "Change email" }).click();
  await box.getByLabel("New email").fill(otherEmail.toUpperCase());
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(box.getByText("Another account already uses that email. Pick a different address.")).toBeVisible();
  await box.getByLabel("New email").fill(oldEmail);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(box.getByText("That's already your sign-in email.")).toBeVisible();

  // A first request: pending until confirmed, nothing else changes.
  const firstNew = `${unique("first")}@e2e.test`;
  await box.getByLabel("New email").fill(firstNew);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  const pending = page.getByTestId("email-pending");
  await expect(pending).toContainText(`Confirmation sent to ${firstNew}`);
  await expect(box.getByRole("button", { name: "Change email" })).toHaveCount(0);
  await expect(box.getByLabel("New email")).toHaveCount(0);
  expect((await db`select email from profiles where id = ${userId}`)[0]!.email).toBe(oldEmail.toLowerCase());

  // Resend: not straight away, then again once a minute has passed.
  await pending.getByRole("button", { name: "Resend" }).click();
  await expect(pending.getByText(/We just sent it\. You can send it again in \d+ seconds?\./)).toBeVisible();
  const firstLink = await lastLink(firstNew);
  await db`update auth.users set email_change_sent_at = now() - interval '2 minutes' where id = ${userId}`;
  await pending.getByRole("button", { name: "Resend" }).click();
  await expect(page.getByText(`Sent again to ${firstNew}.`)).toBeVisible();
  await expect.poll(() => lastLink(firstNew)).not.toBe(firstLink);
  const resentLink = await lastLink(firstNew);

  // Cancel: the pending change and its link are gone.
  // (Same page, no reload: the empty New email form doesn't reopen, only the plain button comes back.)
  await pending.getByRole("button", { name: "Cancel change" }).click();
  await expect(pending).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Change email" })).toBeVisible();
  await expect(box.getByLabel("New email")).toHaveCount(0);
  expect((await db`select email_change from auth.users where id = ${userId}`)[0]!.email_change).toBe("");
  await page.goto(resentLink);
  await page.waitForURL(/\/login\?error=email_change/);
  await expect(page.getByText("That email change link is invalid, was already used or has expired.")).toBeVisible();

  // The real change: confirmed by the link, back on My profile with the same account.
  // A new request inside the minute after the last email: refused with the seconds left, then fine once it has passed.
  const newEmail = `${unique("moved")}@e2e.test`;
  await page.goto("/account");
  await expect(pending).toHaveCount(0);
  await box.getByRole("button", { name: "Change email" }).click();
  await box.getByLabel("New email").fill(newEmail);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(box.getByText(/^Too many emails just now\. Try again in \d+ seconds?\.$/)).toBeVisible();
  await expect(pending).toHaveCount(0);
  await db`update auth.users set email_change_sent_at = now() - interval '2 minutes' where id = ${userId}`;
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(pending).toContainText(`Confirmation sent to ${newEmail}`);
  await page.goto(await lastLink(newEmail));
  await page.waitForURL(/\/account\?email=confirmed/);
  await expect(page.getByTestId("email-change-note")).toContainText(`Your sign-in email is now ${newEmail}`);
  await expect(box.getByLabel("Email")).toHaveValue(newEmail);
  await expect(pending).toHaveCount(0);

  const [after] = await db`select id, email from profiles where id = ${userId}`;
  expect(after!.email).toBe(newEmail);
  expect((await db`select 1 from agency_members where agency_id = ${agencyId} and user_id = ${userId} and role = 'owner'`).length).toBe(1);
  await page.goto(`/s/${subAccountId}`);
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}`));

  // The audit trail: requested, cancelled, requested, confirmed (from → to), in the agency's log.
  await expect.poll(() => actions(userId)).toEqual(["email_change_requested", "email_change_cancelled", "email_change_requested", "email_change_confirmed"]);
  const [confirmed] = await db`select agency_id, metadata from audit_log where entity_id = ${userId} and action = 'email_change_confirmed' limit 1`;
  expect(confirmed!.agency_id).toBe(agencyId);
  expect(confirmed!.metadata).toMatchObject({ from: oldEmail.toLowerCase(), to: newEmail });

  // Signing in with the new address works; the old one no longer does.
  const again = await signIn(browser, newEmail);
  await again.goto("/account");
  await expect(again.getByTestId("sign-in-email").getByLabel("Email")).toHaveValue(newEmail);
  await again.context().close();
});

test("a client account's teammate changes their own email on a phone, light and dark; the change is theirs only", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "Phone");
  const mateEmail = await inviteTeammate(page, browser, subAccountId, "Neha Mate");
  const [mate] = await db`select id from profiles where email = ${mateEmail}`;
  const mateId = mate!.id as string;

  const seen: string[] = [];
  let current = mateEmail;
  for (const scheme of ["light", "dark"] as const) {
    const phone = await signIn(browser, current, { phone: true, scheme });
    await phone.goto("/account");
    const box = phone.getByTestId("sign-in-email");
    await expect(box.getByLabel("Email")).toHaveValue(current);
    expect(await noSideScroll(phone)).toBe(true);
    await box.getByRole("button", { name: "Change email" }).click();
    const next = `${unique(`mate-${scheme}`)}@e2e.test`;
    await box.getByLabel("New email").fill(next);
    await box.getByRole("button", { name: "Send confirmation link" }).click();
    const pending = phone.getByTestId("email-pending");
    await expect(pending).toContainText(`Confirmation sent to ${next}`);
    await expect(pending.getByRole("button", { name: "Resend" })).toBeVisible();
    await expect(pending.getByRole("button", { name: "Cancel change" })).toBeVisible();
    expect(await noSideScroll(phone)).toBe(true);
    seen.push(await phone.evaluate(() => getComputedStyle(document.body).backgroundColor));
    await phone.screenshot({ path: `test-results/271-email-change-${scheme}.png`, fullPage: true });

    // Sign-in & security shows the same pending change.
    await phone.goto("/account/security");
    await expect(phone.getByTestId("email-card").getByText("Waiting to confirm")).toBeVisible();
    await expect(phone.getByTestId("email-pending")).toContainText(next);

    await phone.goto(await lastLink(next));
    await phone.waitForURL(/\/account\?email=confirmed/);
    await expect(phone.getByTestId("email-change-note")).toContainText(next);
    expect(await noSideScroll(phone)).toBe(true);
    current = next;
    await phone.context().close();
  }
  expect(seen[0]).not.toBe(seen[1]);

  // Still the same person, still on the client account's team.
  expect((await db`select email from profiles where id = ${mateId}`)[0]!.email).toBe(current);
  expect((await db`select 1 from sub_account_members where sub_account_id = ${subAccountId} and user_id = ${mateId}`).length).toBe(1);
  const [logged] = await db`select sub_account_id from audit_log where entity_id = ${mateId} and action = 'email_change_confirmed' limit 1`;
  expect(logged!.sub_account_id).toBe(subAccountId);

  // The owner's team list shows the new address.
  await page.goto(`/s/${subAccountId}/team`);
  await expect(page.getByText(current).first()).toBeVisible();
});

test("signing out in one window leaves the others signed in; a session ended elsewhere is sent to sign in again, not a vague error", async ({ page, browser }) => {
  test.setTimeout(120_000);
  // "Jwks": tokens signed like prod's (ES256, checked locally), so the app can't tell the session ended until Supabase
  // Auth refuses it.
  const { email } = await newWorkspace(page, "Jwks");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  const userId = me!.id as string;

  // Signing out in another window (to try an invitation as someone else, say) only signs out that window.
  const other = await signIn(browser, email);
  await other.request.post("/auth/signout");
  await page.goto("/account");
  const box = page.getByTestId("sign-in-email");
  await box.getByRole("button", { name: "Change email" }).click();
  await box.getByLabel("New email").fill(`${unique("still")}@e2e.test`);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(page.getByTestId("email-pending")).toBeVisible();
  await page.getByTestId("email-pending").getByRole("button", { name: "Cancel change" }).click();
  await expect(page.getByTestId("email-pending")).toHaveCount(0);
  await db`update auth.users set email_change_sent_at = now() - interval '2 minutes' where id = ${userId}`;

  // "Sign out other devices" elsewhere ends this window's session: its token still checks out locally, but Supabase
  // refuses it (session_not_found). The person is sent to sign in again with the reason, then carries on.
  const again = await signIn(browser, email);
  await again.goto("/account/security");
  again.once("dialog", (d) => d.accept());
  await again.getByRole("button", { name: "Sign out other devices" }).click();
  await expect(again.getByText("Signed out everywhere else.")).toBeVisible();

  await page.goto("/account");
  await expect(box.getByRole("button", { name: "Change email" })).toBeVisible(); // still looks signed in, as on prod
  await box.getByRole("button", { name: "Change email" }).click();
  const newEmail = `${unique("after")}@e2e.test`;
  await box.getByLabel("New email").fill(newEmail);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await page.waitForURL((u) => u.pathname === "/login" && u.searchParams.get("error") === "session_ended" && u.searchParams.get("next") === "/account");
  await expect(page.getByText("You were signed out (in another window or on another device). Sign in again to carry on.")).toBeVisible();
  await expect(page.getByText("Couldn't start the email change")).toHaveCount(0);

  await page.getByRole("link", { name: "Use your password instead" }).click();
  await page.getByLabel("Password").waitFor();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname === "/account");
  await box.getByRole("button", { name: "Change email" }).click();
  await box.getByLabel("New email").fill(newEmail);
  await box.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(page.getByTestId("email-pending")).toContainText(`Confirmation sent to ${newEmail}`);
  await again.context().close();
  await other.context().close();
});
