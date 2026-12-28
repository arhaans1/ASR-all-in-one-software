import { expect, test, type Browser, type Page } from "@playwright/test";
import { R2_APP_URL } from "../servers/env";
import { cleanUpPlatformAdmin, createClientAccount, db, eventually, newWorkspace, oldInvite, sentTo, signInAdded, signUp, unique, uniquePhone } from "./helpers";

// Adding people without an "Accept invitation" step (docs/ARCHITECTURE.md "Adding people"): a new client account's owner,
// someone on a client account's team, someone on the agency's team; new to ASR CRM and with an account already. And the
// people invited before that, who never accepted: they get in from /login, or all together from the super admin's page.

const mails = async (email: string, words: string) =>
  (await sentTo("resend")).filter((r) => {
    const body = JSON.stringify(r.body);
    return body.toLowerCase().includes(email.toLowerCase()) && body.includes(words);
  });
const fresh = async (browser: Browser) => (await browser.newContext()).newPage();
const phoneOf = async (email: string) => (await db`select lp.phone from login_phones lp join profiles p on p.id = lp.user_id where lower(p.email) = ${email}`)[0]?.phone ?? null;

/** A sign-in with the emailed 6-digit code, in a browser that never signed in before. */
async function emailCodeSignIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email ID").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(`A 6-digit code is on its way to ${email}`)).toBeVisible();
  const mail = await eventually(async () => (await mails(email, "sign-in code")).at(-1), "the code");
  await page.getByLabel("6-digit code").fill(/sign-in code: (\d{6})/.exec(JSON.stringify(mail.body))![1]!);
}

/** The welcome email: how to sign in and the iPhone app, and no invitation to accept. */
async function expectWelcome(email: string) {
  const [mail] = await eventually(async () => ((await mails(email, "account is ready")).length ? await mails(email, "account is ready") : null), "the welcome email");
  const body = JSON.stringify(mail!.body);
  expect(body).toMatch(/https?:\/\/[^"\s]+\/login/);
  expect(body).toContain("https://apps.apple.com/app/asr-crm/id6851807160");
  expect(body).not.toContain("/invite/");
}

test("a new client account's owner, given while creating it, signs in with an email code straight away", async ({ page, browser }) => {
  const { agencyId } = await newWorkspace(page, "Instant");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  const email = `${unique("owner")}@e2e.test`;
  const phone = uniquePhone();
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Owned Clinic");
  await dialog.getByLabel("Owner's email").fill(email);
  await dialog.getByLabel("Owner's phone").fill(phone);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}\/team/);
  const id = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByRole("listitem").filter({ hasText: email })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy new link" })).toHaveCount(0);
  expect(await phoneOf(email)).toBe(phone);
  await expectWelcome(email);

  const owner = await fresh(browser);
  await emailCodeSignIn(owner, email);
  await owner.waitForURL(new RegExp(`/s/${id}`));
  await owner.goto(`/s/${id}/team`);
  await expect(owner.getByRole("button", { name: "Add user" }).first()).toBeVisible();
});

test("someone new on a client account's team, then the same person on the agency's: one account, no acceptance", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Adding");
  const email = `${unique("neha")}@e2e.test`;
  const phone = uniquePhone();
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Neha Staff");
  await dialog.getByLabel("Email").fill(email.toUpperCase());
  await dialog.getByLabel("Phone number").fill(phone);
  for (const box of await dialog.locator('input[name="modules"]').all()) await box.uncheck();
  await dialog.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await dialog.getByRole("button", { name: "Add to team" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`${email} was added and can sign in now.`)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Neha Staff" })).toBeVisible();
  await expectWelcome(email);

  // Their first sign-in, on the app that has WhatsApp codes on: a code to the phone they were added with.
  const wa = await fresh(browser);
  await wa.goto(`${R2_APP_URL}/login?method=whatsapp`);
  await wa.getByLabel("WhatsApp number").fill(phone);
  await wa.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(wa.getByLabel("6-digit code")).toBeVisible();

  // By email: only Contacts opens.
  const neha = await fresh(browser);
  await emailCodeSignIn(neha, email);
  await neha.waitForURL(new RegExp(`/s/${subAccountId}`));
  await neha.goto(`/s/${subAccountId}/payments`);
  await expect(neha.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // The same person on the agency's team too: the same account, their name kept.
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Add user" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Somebody Else");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone number").fill(phone);
  await dialog.getByRole("button", { name: "Add to team" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: "Neha Staff" })).toBeVisible();
  expect(await db`select 1 from auth.users where lower(email) = ${email}`).toHaveLength(1);
  await neha.goto(`/agency/${agencyId}`);
  await expect(neha.getByRole("heading", { name: "Client accounts" })).toBeVisible();

  // Twice on one team is refused, and their role stays.
  await page.getByRole("button", { name: "Add user" }).click();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone number").fill(phone);
  await dialog.getByRole("button", { name: "Add to team" }).click();
  await expect(dialog.getByText("They're already on this team.")).toBeVisible();
});

test("adding someone who already uses ASR CRM: on the team at once, but the typed phone can't sign in to their account", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Known");
  const them = await fresh(browser);
  const email = `${unique("known")}@e2e.test`;
  await signUp(them, "Known Person", email);
  const own = await phoneOf(email);
  const typed = uniquePhone();
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone number").fill(typed);
  await dialog.getByRole("button", { name: "Add to team" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "Known Person" })).toBeVisible();
  expect(await phoneOf(email)).toBe(own);
  expect(await db`select 1 from login_phones where phone = ${typed}`).toHaveLength(0);
  await them.goto("/");
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
});

test("someone invited before who never accepted: a code or a password signs them in, on the team; the old link opens the account", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Before");
  const email = `${unique("waiting")}@e2e.test`;
  const phone = uniquePhone();
  const link = await oldInvite(subAccountId, email, { phone });
  await page.goto(`/s/${subAccountId}/team`);
  const pending = page.getByRole("listitem").filter({ hasText: email }).filter({ has: page.getByRole("button", { name: "Cancel invite" }) });
  await expect(pending).toBeVisible();

  // Plain /login, no link: never "No account found".
  const them = await fresh(browser);
  await emailCodeSignIn(them, email);
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  expect(await phoneOf(email)).toBe(phone);
  await page.reload();
  await expect(pending).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: email })).toBeVisible();

  // The old email's link: straight to the account when signed in, a plain sign-in when not; someone else can't use it.
  await them.goto(link);
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  const later = await fresh(browser);
  await later.goto(link);
  await expect(later.getByText(`You're already on the team. Sign in as ${email}.`)).toBeVisible();
  await page.goto(link);
  await expect(page.getByText("This invitation has already been used.")).toBeVisible();

  // By WhatsApp, with the phone on the invitation.
  const waEmail = `${unique("wa-waiting")}@e2e.test`;
  const waPhone = uniquePhone();
  await oldInvite(subAccountId, waEmail, { phone: waPhone });
  const wa = await fresh(browser);
  await wa.goto(`${R2_APP_URL}/login?method=whatsapp`);
  await wa.getByLabel("WhatsApp number").fill(waPhone);
  await wa.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await expect(wa.getByLabel("6-digit code")).toBeVisible();
  expect(await phoneOf(waEmail)).toBe(waPhone);

  // With an account and a password already, invited to the agency.
  const member = `${unique("member")}@e2e.test`;
  const m = await fresh(browser);
  await signUp(m, "Has Account", member);
  await m.context().clearCookies();
  await oldInvite(agencyId, member);
  await signInAdded(m, "Has Account", member);
  await m.waitForURL(new RegExp(`/agency/${agencyId}`));

  // A cancelled invitation lets nobody in.
  const gone = `${unique("gone")}@e2e.test`;
  await oldInvite(subAccountId, gone);
  await db`update invitations set revoked_at = now() where email = ${gone}`;
  const nobody = await fresh(browser);
  await nobody.goto("/login");
  await nobody.getByLabel("Email ID").fill(gone);
  await nobody.getByRole("button", { name: "Email me a code" }).click();
  await expect(nobody.getByText("No account found for that email.")).toBeVisible();
});

test("the super admin puts everyone still invited on their teams, without emailing them", async ({ page }) => {
  const { email: me, agencyId, subAccountId } = await newWorkspace(page, "Backfill");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  const other = await createClientAccount(page, agencyId, "Second Clinic");
  const [a, b, late] = ["bf-a", "bf-b", "bf-late"].map((n) => `${unique(n)}@e2e.test`) as [string, string, string];
  const phone = uniquePhone();
  await oldInvite(subAccountId, a, { phone });
  await oldInvite(other, a, { phone });
  await oldInvite(agencyId, b);
  await oldInvite(subAccountId, late);
  await db`update invitations set expires_at = now() - interval '1 day' where email = ${late}`;
  const accounts = async (email: string) => (await db`select sub_account_id from sub_account_members m join profiles p on p.id = m.user_id where lower(p.email) = ${email}`).length;

  const [{ id: myId }] = (await db`select id from auth.users where lower(email) = ${me.toLowerCase()}`) as unknown as [{ id: string }];
  await db`insert into platform_admins (user_id, role) values (${myId}, 'admin') on conflict (user_id) do update set role = 'admin'`;
  try {
    await page.goto("/admin");
    await page.getByRole("button", { name: /^Pending invitations/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Put them on their teams" }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    expect([await accounts(a), await accounts(late)]).toEqual([2, 0]);
    expect(await phoneOf(a)).toBe(phone);
    expect(await db`select 1 from agency_members m join profiles p on p.id = m.user_id where m.agency_id = ${agencyId} and lower(p.email) = ${b}`).toHaveLength(1);

    // Again, with the ones whose link ran out.
    await page.reload();
    await page.getByRole("button", { name: /^Pending invitations/ }).click();
    await dialog.getByRole("checkbox", { name: /past its 7 days/ }).check();
    await dialog.getByRole("button", { name: "Put them on their teams" }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    expect(await accounts(late)).toBe(1);
    expect(await mails(a, "")).toHaveLength(0);
  } finally {
    await cleanUpPlatformAdmin(myId);
  }
});
