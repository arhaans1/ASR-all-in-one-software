import { expect, test, type Page } from "@playwright/test";
import { createAgency, createClientAccount, db, newWorkspace, signUp, unique, cleanUpPlatformAdmin, uniquePhone } from "./helpers";

test("sign up, create an agency, then a client account", async ({ page, browser }) => {
  const email = `${unique("owner")}@e2e.test`;
  await signUp(page, "Asha Owner", email);
  await expect(page.getByRole("heading", { name: "Set up your agency" })).toBeVisible();

  const agencyId = await createAgency(page, "Sunrise Agency");
  await expect(page.getByRole("heading", { name: "Client accounts" })).toBeVisible();
  await expect(page.getByText("Sunrise Agency").first()).toBeVisible();

  const subAccountId = await createClientAccount(page, agencyId, "Smile Dental");
  const [row] = await db`select s.name, s.agency_id, m.role from sub_accounts s join agency_members m on m.agency_id = s.agency_id
    join profiles p on p.id = m.user_id where s.id = ${subAccountId} and p.email = ${email}`;
  expect(row).toMatchObject({ name: "Smile Dental", agency_id: agencyId });

  // The new account opens and the owner sees its menu.
  await page.goto(`/s/${subAccountId}`);
  await expect(page.getByRole("link", { name: "Contacts" }).first()).toBeVisible();

  // Signing in again (a fresh browser) lands on their agency's dashboard. With one agency there's no chooser:
  // /workspaces opens the same dashboard, which lists the account.
  const again = await (await browser.newContext()).newPage();
  await again.goto("/login?method=password");
  await again.getByLabel("Email").fill(email);
  await again.getByLabel("Password").fill("e2e-password-1");
  await again.getByRole("button", { name: "Sign in" }).click();
  await again.waitForURL(new RegExp(`/agency/${agencyId}$`));
  await again.goto("/workspaces");
  await again.waitForURL(new RegExp(`/agency/${agencyId}$`));
  await expect(again.getByText("Smile Dental").first()).toBeVisible();
});

/** The owner invites `email` into a client account (Contacts only) and that person accepts in `member`. */
async function inviteToAccount(owner: Page, member: Page, subAccountId: string, email: string) {
  await owner.goto(`/s/${subAccountId}/team`);
  await owner.getByRole("button", { name: "Invite" }).first().click();
  const inv = owner.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  await member.goto(new URL((await linkIn())!).pathname);
  await member.getByRole("button", { name: "Accept invitation" }).click();
  await member.waitForURL(new RegExp(`/s/${subAccountId}`));
}

/** No agency wording anywhere a client-account-only person can look: the page, the switcher and the user menu. */
async function expectNoAgencyWording(page: Page) {
  await expect(page.locator("main").getByText(/agenc|client account|workspace/i)).toHaveCount(0);
  const nav = page.locator("aside, nav").first();
  await expect(nav.getByText(/All workspaces|Client accounts|Agencies/)).toHaveCount(0);
  await page.getByRole("button", { name: /Meena/ }).first().click();
  await expect(page.getByRole("menuitem", { name: "All workspaces" })).toHaveCount(0);
  await page.keyboard.press("Escape");
}

test("each level lands in its own place: client account, agency dashboard, super admin area", async ({ page, browser }) => {
  const { email: ownerEmail, agencyId, subAccountId: first } = await newWorkspace(page, "Levels");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;
  const second = await createClientAccount(page, agencyId, "Levels Bakery");

  // Meena works only in one client account: "/" (and /workspaces) take her straight into it.
  const ctx = await browser.newContext();
  const meena = await ctx.newPage();
  const meenaEmail = `${unique("meena")}@e2e.test`;
  await signUp(meena, "Meena Pillai", meenaEmail);
  await inviteToAccount(page, meena, first, meenaEmail);
  // Their only client account, which opens its Dashboard (a redirect on the server, with no loading screen between).
  await meena.goto("/");
  await meena.waitForURL(new RegExp(`/s/${first}(/dashboard)?$`));
  await meena.goto("/workspaces");
  await meena.waitForURL(new RegExp(`/s/${first}(/dashboard)?$`));
  await meena.getByRole("button", { name: /Levels Clinic/ }).first().click();
  await expect(meena.getByRole("menuitem", { name: /All workspaces|All accounts/ })).toHaveCount(0);
  await expect(meena.getByText("Client accounts")).toHaveCount(0);
  await expect(meena.getByText("Your account", { exact: true })).toBeVisible();
  await meena.keyboard.press("Escape");
  await meena.getByRole("button", { name: /Meena/ }).first().click();
  await expect(meena.getByRole("menuitem", { name: /All workspaces|All accounts/ })).toHaveCount(0);
  await meena.keyboard.press("Escape");

  // In a second account she gets a plain list of just her accounts, with no agency wording.
  await inviteToAccount(page, meena, second, meenaEmail);
  await meena.goto("/");
  await meena.waitForURL(/\/workspaces$/);
  await expect(meena.getByRole("heading", { name: "Your accounts" })).toBeVisible();
  await expect(meena.getByRole("link", { name: /Levels Clinic/ })).toBeVisible();
  await expect(meena.getByRole("link", { name: /Levels Bakery/ })).toBeVisible();
  await expect(meena.getByPlaceholder("Search your accounts")).toBeVisible();
  await expectNoAgencyWording(meena);
  await ctx.close();

  // The agency owner lands on the agency's dashboard.
  await page.goto("/");
  await page.waitForURL(new RegExp(`/agency/${agencyId}$`));

  // The super admin lands on the super admin area (and can still open the chooser).
  const [me] = await db`select id from profiles where email = lower(${ownerEmail})`;
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'owner')`;
  await page.goto("/");
  await page.waitForURL(/\/admin$/);
  await page.goto("/workspaces");
  await expect(page.getByRole("link", { name: /Super admin/ }).first()).toBeVisible();
  await cleanUpPlatformAdmin(me!.id);
});
