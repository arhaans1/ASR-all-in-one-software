import { expect, test, type Page } from "@playwright/test";
import { createAgency, createClientAccount, signUp, unique, uniquePhone } from "./helpers";

// The user menu (bottom of the sidebar): every link in it opens a real page, never "Page not found", for the agency
// team and for a client's own people; My profile is /account, and the switcher shows a client as "Client".

/** Opens the user menu and returns every link in it. */
async function menuLinks(page: Page, name: string): Promise<string[]> {
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  const items = page.getByRole("menuitem");
  await expect(items.filter({ hasText: "My profile" })).toBeVisible();
  const hrefs = await items.evaluateAll((els) => els.map((e) => e.getAttribute("href")).filter((h): h is string => !!h));
  await page.keyboard.press("Escape");
  return hrefs;
}

async function everyLinkOpens(page: Page, hrefs: string[]) {
  expect(hrefs).toContain("/account");
  for (const href of hrefs) {
    const res = await page.goto(href);
    expect(res?.status(), href).toBeLessThan(400);
    await expect(page.getByText("Page not found"), href).toHaveCount(0);
  }
}

test("every link in the user menu opens a page, for the agency team and the client", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const owner = `${unique("menu")}@e2e.test`;
  await signUp(page, "Menu Owner", owner);
  const agencyId = await createAgency(page, `Menu Agency ${owner.slice(5, 11)}`);
  const sub = await createClientAccount(page, agencyId, "Menu Clinic");

  // The agency owner, from the agency and from the client account.
  await page.goto(`/agency/${agencyId}`);
  await everyLinkOpens(page, await menuLinks(page, "Menu Owner"));
  await page.goto(`/s/${sub}/dashboard`);
  await everyLinkOpens(page, await menuLinks(page, "Menu Owner"));

  // My profile, clicked: /account.
  await page.goto(`/s/${sub}/dashboard`);
  await page.getByRole("button", { name: /Menu Owner/ }).first().click();
  await page.getByRole("menuitem", { name: /My profile/ }).click();
  await page.waitForURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  // An old or guessed /account/dashboard opens My profile too.
  await page.goto("/account/dashboard");
  await page.waitForURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();

  // The client joins the account the agency manages.
  const email = `${unique("menuc")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Nila Menon", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // The switcher shows them as the client, not Admin, and not the agency behind the account.
  await client.goto(`/s/${sub}/dashboard`);
  const switcher = client.getByRole("button", { name: "Menu Clinic" }).first();
  await expect(switcher).toContainText("Client");
  await expect(switcher).not.toContainText("Admin");
  await expect(switcher).not.toContainText("Menu Agency");

  await everyLinkOpens(client, await menuLinks(client, "Nila Menon"));
  await client.goto(`/s/${sub}/dashboard`);
  await client.getByRole("button", { name: /Nila Menon/ }).first().click();
  await client.getByRole("menuitem", { name: /My profile/ }).click();
  await client.waitForURL(/\/account$/);
  await expect(client.getByRole("heading", { name: "My profile" })).toBeVisible();
  await ctx.close();
});
