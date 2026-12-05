import { expect, test } from "@playwright/test";
import { createAgency, createClientAccount, db, signUp, unique } from "./helpers";

test("sign up, create an agency, then a client account", async ({ page }) => {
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

  // Signing out and back in lands on the same workspaces.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("link", { name: "Sunrise Agency Owner" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Smile Dental/ })).toBeVisible();
});
