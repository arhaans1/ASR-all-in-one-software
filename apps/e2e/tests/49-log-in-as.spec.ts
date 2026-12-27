import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("log in as: the owner sees the app as a teammate with Contacts only, a change is logged under both names, and Exit returns", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "LogInAs");
  // "Log in as" is a super-admin-only key: the platform owner switches it on for the agency.
  await db`insert into agency_superadmin_keys (agency_id, permission_key) values (${agencyId}, 'users.impersonate')`;

  // Meena joins with Contacts only.
  const email = `${unique("meena")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Contacts", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const meena = await ctx.newPage();
  await signUp(meena, "Meena Pillai", email);
  await meena.goto(new URL((await linkIn())!).pathname);
  await meena.getByRole("button", { name: "Accept invitation" }).click();
  await meena.waitForURL(new RegExp(`/s/${subAccountId}`));
  await ctx.close();

  // The owner logs in as her.
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("listitem").filter({ hasText: email }).getByRole("button", { name: "Log in as" }).click();
  await expect(page.getByText("You are viewing as Meena Pillai.")).toBeVisible();
  const nav = page.getByRole("navigation").first();
  await expect(nav.getByRole("link", { name: "Contacts" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Payments" })).toHaveCount(0);
  await page.goto(`/s/${subAccountId}/payments`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // A contact added now is logged as the owner, logged in as Meena.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Kiran");
  await add.getByLabel("Email").fill(`${unique("kiran")}@gmail.com`);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();

  // Exit: back to the owner's own view.
  await page.getByRole("button", { name: "Exit" }).click();
  await expect(page.getByText("You are viewing as")).toHaveCount(0);
  await page.goto(`/s/${subAccountId}/payments`);
  await expect(page.getByRole("heading", { name: "Payments" }).first()).toBeVisible();

  await page.goto(`/s/${subAccountId}/activity`);
  await eventually(async () => (await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId} and first_name = 'Kiran'`)[0]!.n === 1, "Kiran");
  await expect(page.getByText("LogInAs Owner (logged in as Meena Pillai)").first()).toBeVisible();
});
