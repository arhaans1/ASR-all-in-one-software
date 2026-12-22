import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace } from "./helpers";

test("agency roles: a client role with its own permissions, pushed to every client account (and new ones), renamed, deleted", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "RolesHQ");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for a second client account

  await page.goto(`/agency/${agencyId}/roles`);
  await page.getByRole("button", { name: "New role" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Name").fill("Front desk lead");
  await expect(dlg.getByLabel("Start from")).toHaveValue(/.+/);
  await expect(dlg.getByLabel("Start from").locator("option:checked")).toHaveText("Team member (client account)");
  await dlg.getByRole("button", { name: "Create role" }).click();
  await expect(page.getByText("Role created. Open it to change its permissions.")).toBeVisible();

  const row = page.getByRole("listitem").filter({ hasText: "Front desk lead" });
  await expect(row).toContainText("Custom");
  await expect(row).toContainText("2 permissions · 0 people"); // the dashboard and custom code on pages, from Team member
  await row.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Front desk lead" }) });
  await sheet.getByRole("checkbox", { name: "Open contacts" }).check();
  await sheet.getByRole("button", { name: /^Contacts/ }).click();
  await sheet.getByRole("checkbox", { name: "Add contacts" }).check();
  await expect(sheet.getByRole("button", { name: /^Contacts/ })).toContainText("2/");
  // Each tick saves at once for everyone with the role, and says so with an Undo.
  const saved = sheet.getByTestId("role-last-change");
  await expect(saved).toHaveText(/Saved for everyone with this role\./);
  await saved.getByRole("button", { name: "Undo" }).click();
  await expect(saved).toHaveText("Undone.");
  await expect(sheet.getByRole("checkbox", { name: "Add contacts" })).not.toBeChecked();
  await sheet.getByRole("checkbox", { name: "Add contacts" }).check();
  await expect(sheet.getByRole("button", { name: /^Contacts/ })).toContainText("2/");

  // Push it: the existing account gets a copy, and so does one made afterwards.
  await sheet.getByRole("button", { name: "Push to all client accounts" }).click();
  await expect(page.getByText("Pushed: 1 new, 0 updated. New client accounts get it too.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toContainText("In every client account");
  await expect(row).toContainText("4 permissions");

  await page.goto(`/s/${subAccountId}/team/roles`);
  const copy = page.getByRole("listitem").filter({ hasText: "Front desk lead" });
  await expect(copy).toBeVisible();
  const second = await createClientAccount(page, agencyId, "Roles Second Clinic");
  await page.goto(`/s/${second}/team/roles`);
  await expect(page.getByRole("listitem").filter({ hasText: "Front desk lead" })).toBeVisible();
  const perms = await db<{ permission_key: string }[]>`
    select rp.permission_key from role_permissions rp join roles r on r.id = rp.role_id
    where r.sub_account_id = ${second} and r.name = 'Front desk lead' order by 1`;
  expect(perms.map((p) => p.permission_key)).toEqual(["contacts.create", "contacts.view", "dashboard.view", "funnels.custom_code"]);

  // Rename and delete the agency's role (nobody holds it); the accounts keep their copies.
  await page.goto(`/agency/${agencyId}/roles`);
  await row.getByRole("button", { name: "Edit" }).click();
  await sheet.getByLabel("Role name").fill("Reception lead");
  await sheet.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Renamed.")).toBeVisible();
  const sheet2 = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Reception lead" }) });
  await expect(sheet2).toBeVisible();
  await sheet2.getByRole("button", { name: "Delete role" }).click();
  const confirm = page.getByRole("dialog").filter({ hasText: "Nobody has this role." });
  await confirm.getByRole("button", { name: "Delete role" }).click();
  await expect(page.getByText("Role deleted.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Reception lead" })).toHaveCount(0);
  await page.goto(`/s/${second}/team/roles`);
  await expect(page.getByRole("listitem").filter({ hasText: "Front desk lead" })).toBeVisible();
});
