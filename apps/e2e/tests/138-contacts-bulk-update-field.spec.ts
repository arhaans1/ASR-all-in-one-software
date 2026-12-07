import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("contacts list: Update field sets Source and a dropdown custom field in bulk, then clears it", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BulkField");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const ids = { agency_id: sub!.agency_id as string, sub_account_id: subAccountId };
  await db`insert into custom_field_definitions ${db({ ...ids, object: "contact", key: "plan", label: "Plan", type: "select", options: ["Basic", "Pro"] })}`;
  for (const name of ["Anil Kumar", "Bina Shah", "Chitra Iyer"]) {
    const [first, last] = name.split(" ");
    await db`insert into contacts ${db({ ...ids, first_name: first!, last_name: last!, email: `${unique(first!.toLowerCase())}@gmail.com`, source: first === "Anil" ? "Referral" : null })}`;
  }
  const rows = () => db`select first_name, source, custom_fields from contacts where sub_account_id = ${subAccountId} order by first_name`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("checkbox", { name: "Select all on this page" }).check();
  await page.getByRole("button", { name: "Update field" }).click();
  let dialog = page.getByRole("dialog", { name: "Update a field on 3 contacts" });
  await dialog.getByRole("combobox", { name: "Field" }).selectOption({ label: "Source" });
  await dialog.getByRole("textbox", { name: "New Source" }).fill("Expo 2026");
  await dialog.getByRole("button", { name: "Update" }).click();
  await expect(page.getByText("Updated 3 contacts.")).toBeVisible();
  await eventually(async () => {
    const r = await rows();
    return r.every((c) => c.source === "Expo 2026") ? r : undefined;
  }, "Source set on everyone");

  // A dropdown field offers its choices; two contacts only.
  await page.getByRole("checkbox", { name: "Select Anil Kumar" }).check();
  await page.getByRole("checkbox", { name: "Select Bina Shah" }).check();
  await page.getByRole("button", { name: "Update field" }).click();
  dialog = page.getByRole("dialog", { name: "Update a field on 2 contacts" });
  await dialog.getByRole("combobox", { name: "Field" }).selectOption({ label: "Plan" });
  await dialog.getByRole("combobox", { name: "New Plan" }).selectOption("Pro");
  await dialog.getByRole("button", { name: "Update" }).click();
  await expect(page.getByText("Updated 2 contacts.")).toBeVisible();
  await eventually(async () => {
    const r = await rows();
    return r.map((c) => (c.custom_fields as Record<string, unknown>).plan ?? null).join() === "Pro,Pro," ? r : undefined;
  }, "Plan set on Anil and Bina");

  // Clear it for everyone: Chitra had none, so she's counted as already like that.
  await page.getByRole("checkbox", { name: "Select all on this page" }).check();
  await page.getByRole("button", { name: "Update field" }).click();
  dialog = page.getByRole("dialog", { name: "Update a field on 3 contacts" });
  await dialog.getByRole("combobox", { name: "Field" }).selectOption({ label: "Plan" });
  await dialog.getByRole("checkbox", { name: "Clear this field instead" }).check();
  await dialog.getByRole("button", { name: "Clear field" }).click();
  await expect(page.getByText("Cleared the field on 2 contacts. 1 contact already was like that.")).toBeVisible();
  const after = await rows();
  expect(after.every((c) => !("plan" in (c.custom_fields as Record<string, unknown>)))).toBe(true);
});
