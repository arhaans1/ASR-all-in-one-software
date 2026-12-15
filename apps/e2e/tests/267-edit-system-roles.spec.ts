import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/HIERARCHY.md "Editing system roles": the agency owner changes a built-in role for their agency only, sees
// built-in permissions an update added since, and resets it to default. The Agency owner role can't lose the keys
// needed to manage roles and the team.
test("edit system roles: change one for the agency, see new built-in permissions, reset to default, owner keys stay", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "SysRoles");
  const roleId = async (key: string) => (await db<{ id: string }[]>`select id from roles where key = ${key} and is_system`)[0]!.id;
  const admin = await roleId("sub_admin");
  const edits = () => db<{ permissions: string[] }[]>`select permissions from agency_role_edits where agency_id = ${agencyId} and role_id = ${admin}`;

  await page.goto(`/agency/${agencyId}/roles`);
  const rowOf = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name: `Edit ${name}`, exact: true }) });
  const row = rowOf("Account admin");
  const before = Number((await row.innerText()).match(/(\d+) permissions/)![1]);
  await row.getByRole("button", { name: "Edit Account admin" }).click();
  const sheet = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Account admin" }) });
  await expect(sheet.getByText("Using the built-in permissions.")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Reset to default" })).toHaveCount(0);

  // Switch off "Delete contacts": saved for this agency only, shown as Edited.
  await sheet.getByRole("button", { name: /^Contacts/ }).click();
  await sheet.getByRole("checkbox", { name: "Delete contacts" }).uncheck();
  await expect(sheet.getByText("Your agency's version of this built-in role.")).toBeVisible();
  await expect.poll(async () => (await edits())[0]?.permissions.includes("contacts.delete")).toBe(false);
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Edited");
  await expect(row).toContainText(`${before - 1} permissions`);
  // The client account sees the agency's version of the role.
  await page.goto(`/s/${subAccountId}/team/roles`);
  const accountRow = page.getByRole("listitem").filter({ hasText: /^Account admin/ });
  await expect(accountRow).toContainText(`${before - 1} permissions`);
  await expect(accountRow).toContainText("Edited by your agency");
  await accountRow.getByRole("button", { name: "View" }).click();
  await expect(page.getByRole("dialog").getByText(/Edited by your agency: this is its version/)).toBeVisible();
  await page.keyboard.press("Escape");

  // An update added "Export contacts" to the built-in role after the edit: it's offered, not added.
  await db`update agency_role_edits set permissions = array_remove(permissions, 'contacts.export'), base_permissions = array_remove(base_permissions, 'contacts.export')
           where agency_id = ${agencyId} and role_id = ${admin}`;
  await page.goto(`/agency/${agencyId}/roles`);
  await expect(row).toContainText("1 new");
  await row.getByRole("button", { name: "Edit Account admin" }).click();
  const fresh = sheet.getByTestId("role-new-defaults");
  await expect(fresh).toContainText("New in an update");
  await expect(fresh.getByRole("listitem")).toHaveText(["Export contacts"]);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(fresh).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Reset to default" })).toBeVisible();
    await page.screenshot({ path: `test-results/267-system-role-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await fresh.getByRole("button", { name: "Keep them off" }).click();
  await expect(page.getByText("Kept them off.")).toBeVisible();
  await expect(fresh).toHaveCount(0);
  await expect.poll(async () => (await edits())[0]?.permissions.includes("contacts.export")).toBe(false);

  // Reset to default: the built-in permissions come back and the agency's version is gone.
  await sheet.getByRole("button", { name: "Reset to default" }).click();
  const confirm = page.getByRole("dialog").filter({ hasText: "Reset “Account admin” to default?" });
  await confirm.getByRole("button", { name: "Reset to default" }).click();
  await expect(page.getByText("Back to the built-in permissions.")).toBeVisible();
  await expect(row).not.toContainText("Edited");
  await expect(row).toContainText(`${before} permissions`);
  expect(await edits()).toHaveLength(0);

  // The Agency owner role can't lose "See client accounts", so someone can always manage roles and the team.
  const owner = rowOf("Agency owner");
  await owner.getByRole("button", { name: "Edit Agency owner" }).click();
  const ownerSheet = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Agency owner" }) });
  const seeAccounts = ownerSheet.getByRole("checkbox", { name: "See client accounts" });
  await expect(seeAccounts).toBeChecked();
  await expect(seeAccounts).toBeDisabled();
  expect(await db`select 1 from agency_role_edits where agency_id = ${agencyId}`).toHaveLength(0);
});
