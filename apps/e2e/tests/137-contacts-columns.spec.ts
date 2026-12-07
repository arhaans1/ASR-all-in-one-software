import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md "Choose columns": each person picks the contacts table's columns, custom fields included.
test("Contacts: choose, order and reset the table's columns, including a custom field", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ColPick");
  await db`insert into custom_field_definitions (agency_id, sub_account_id, object, key, label, type, position)
    values (${agencyId}, ${subAccountId}, 'contact', 'city', 'City', 'text', 99)`;
  await db`insert into contacts (agency_id, sub_account_id, first_name, email, source, lead_score, custom_fields)
    values (${agencyId}, ${subAccountId}, 'Kavya', 'kavya@example.com', 'Facebook ad', 42, ${db.json({ city: "Pune" })})`;

  await page.goto(`/s/${subAccountId}/contacts`);
  const headers = () => page.locator("table thead th").allInnerTexts();
  await expect.poll(headers).toEqual(["", "Name", "Email", "Phone", "Tags", "Added"]);

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Hide Phone" }).click();
  await dialog.getByRole("button", { name: "Hide Tags" }).click();
  await dialog.getByRole("button", { name: "+ City" }).click();
  await dialog.getByRole("button", { name: "+ Lead score" }).click();
  await dialog.getByRole("button", { name: "+ Source" }).click();
  await dialog.getByRole("button", { name: "Move City up" }).click();
  await dialog.getByRole("button", { name: "Save columns" }).click();

  await expect.poll(headers).toEqual(["", "Name", "Email", "City", "Added", "Lead score", "Source"]);
  const row = page.locator("table tbody tr").filter({ hasText: "Kavya" });
  await expect(row).toContainText("Pune");
  await expect(row).toContainText("42");
  await expect(row).toContainText("Facebook ad");

  // Kept after a reload (this browser), and Reset goes back to the defaults.
  await page.reload();
  await expect.poll(headers).toEqual(["", "Name", "Email", "City", "Added", "Lead score", "Source"]);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset" }).click();
  await expect.poll(headers).toEqual(["", "Name", "Email", "Phone", "Tags", "Added"]);
});
