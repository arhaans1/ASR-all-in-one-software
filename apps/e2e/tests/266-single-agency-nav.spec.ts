import { expect, test, type Page } from "@playwright/test";
import { newWorkspace, uniquePhone } from "./helpers";

// Someone who works in exactly one agency (and isn't platform staff) has no chooser: "/" and /workspaces open the
// agency's dashboard (Client accounts), and neither the sidebar, the user menu nor the account switcher offers
// "Workspaces" / "All workspaces".
// With a second agency the chooser comes back. Checked in light and dark.

const userMenu = (page: Page, name: RegExp) => page.getByRole("button", { name }).last();
const sidebar = (page: Page) => page.locator("aside").first();

async function expectNoChooser(page: Page, menu: RegExp) {
  await expect(sidebar(page).getByRole("link", { name: "Workspaces", exact: true })).toHaveCount(0);
  await userMenu(page, menu).click();
  await expect(page.getByRole("menuitem", { name: "My profile" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "All workspaces" })).toHaveCount(0);
  await page.keyboard.press("Escape");
}

// The account switcher at the top of the sidebar: its footer link to the chooser, or none.
async function switcherHome(page: Page, current: RegExp) {
  await sidebar(page).getByRole("button", { name: current }).first().click();
  const panel = page.getByTestId("account-switcher");
  await expect(panel).toBeVisible();
  const count = await panel.getByRole("link", { name: "All workspaces" }).count();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  return count;
}

const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("one agency: lands on its dashboard, no Workspaces links, /workspaces goes to the agency; two agencies: the chooser", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { email, agencyId } = await newWorkspace(page, "Solo");
  const agencyName = `Solo Agency ${email.slice(5, 11)}`; // as newWorkspace names it
  const menu = /Solo Owner/;

  const seen: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await page.waitForURL(new RegExp(`/agency/${agencyId}$`));
    await expect(page.getByRole("heading", { name: "Client accounts" })).toBeVisible();
    await expect(page.getByText("Solo Clinic").first()).toBeVisible();
    await expectNoChooser(page, menu);
    expect(await switcherHome(page, new RegExp(agencyName))).toBe(0);
    seen.push(await background(page));

    await page.goto("/workspaces");
    await page.waitForURL(new RegExp(`/agency/${agencyId}$`));
    await expect(page.getByRole("heading", { name: "Client accounts" })).toBeVisible();

    // My profile (outside any workspace): a way back to the agency, not to a chooser.
    await page.goto("/account");
    await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: new RegExp(`^Back to ${agencyName}`) })).toHaveCount(1);
    await expectNoChooser(page, menu);
    await sidebar(page).getByRole("link", { name: new RegExp(`^Back to ${agencyName}`) }).click();
    await page.waitForURL(new RegExp(`/agency/${agencyId}$`));
  }
  expect(seen[0]).not.toEqual(seen[1]); // the page really was drawn in each theme

  // A fresh browser (nothing remembered) signing in lands on the agency too, and My profile still leads back to it.
  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto("/login?method=password");
  await fresh.getByLabel("Email").fill(email);
  await fresh.getByLabel("Password").fill("e2e-password-1");
  await fresh.getByRole("button", { name: "Sign in" }).click();
  await fresh.waitForURL(new RegExp(`/agency/${agencyId}$`));
  await fresh.goto("/account");
  await expect(sidebar(fresh).getByRole("link", { name: new RegExp(`^Back to ${agencyName}`) })).toHaveCount(1);
  await fresh.context().close();

  // Someone else's agency invites them as well: now there are two, so the chooser and its links are back.
  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  const { agencyId: otherAgency } = await newWorkspace(other, "Second");
  await other.goto(`/agency/${otherAgency}/team`);
  await other.getByRole("button", { name: "Invite" }).click();
  const inv = other.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  await page.goto(new URL((await linkIn())!).pathname);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await page.waitForURL(new RegExp(`/agency/${otherAgency}`));
  await ctx.close();

  await page.goto("/");
  await page.waitForURL(/\/workspaces$/);
  await expect(page.getByRole("link", { name: new RegExp(agencyName) }).first()).toBeVisible();
  await expect(sidebar(page).getByRole("link", { name: "Workspaces", exact: true })).toBeVisible();
  await userMenu(page, menu).click();
  await expect(page.getByRole("menuitem", { name: "All workspaces" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(`/agency/${agencyId}`);
  expect(await switcherHome(page, new RegExp(agencyName))).toBe(1);
});
