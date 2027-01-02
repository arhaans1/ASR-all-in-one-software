import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function addField(page: Page, name: string, type: string, choices?: string) {
  await page.getByRole("button", { name: "Add field" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Field name").fill(name);
  await dialog.getByLabel("Type").selectOption({ label: type });
  if (choices) await dialog.getByLabel("Choices").fill(choices);
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: name }).first()).toBeVisible();
}

test("Custom fields: add several types, order and group them, rename and delete; values on a contact; the CSV export carries them with the account's dates", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Fields");
  await page.goto(`/s/${subAccountId}/contacts/fields`);
  await expect(page.getByRole("heading", { name: "Custom fields" })).toBeVisible();

  await addField(page, "Budget", "Money (₹)");
  await addField(page, "Lead stage", "Dropdown (one choice)", "Cold\nWarm\nHot");
  await addField(page, "Next call", "Date");
  await addField(page, "VIP", "Yes / no");

  // Order: VIP moves above Next call (each arrow says which field it moves).
  const order = async () => (await db`select label from custom_field_definitions where sub_account_id = ${subAccountId} and not is_system order by position`).map((r) => r.label);
  await page.getByRole("button", { name: "Move VIP up" }).click();
  await expect.poll(order).toEqual(["Budget", "Lead stage", "VIP", "Next call"]);

  // Rename a field: its values (key) stay.
  await page.getByRole("listitem").filter({ hasText: "Lead stage" }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog").getByLabel("Field name").fill("Temperature");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Temperature" })).toBeVisible();

  // A group, and Budget moved into it.
  await page.goto(`/s/${subAccountId}/contacts/fields?tab=groups`);
  await page.getByRole("button", { name: "Add group" }).first().click();
  await page.getByRole("dialog").getByLabel("Group name").fill("Clinic details");
  await page.getByRole("dialog").getByRole("button", { name: "Add group" }).click();
  await expect(page.getByText("Clinic details").first()).toBeVisible();
  await page.goto(`/s/${subAccountId}/contacts/fields`);
  await page.getByLabel("Select Budget").check();
  await page.getByLabel("Move to group").selectOption({ label: "Clinic details" });
  await page.getByRole("button", { name: /^Move/ }).filter({ hasText: "Move" }).first().click();
  await expect.poll(async () => (await db`select g.name from custom_field_definitions f join custom_field_groups g on g.id = f.group_id where f.sub_account_id = ${subAccountId} and f.label = 'Budget'`)[0]?.name).toBe("Clinic details");

  // A contact with values in every field.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Kavya");
  await dialog.getByLabel("Last name").fill("Iyer");
  await dialog.getByLabel("Email", { exact: true }).fill("kavya.iyer@e2e.test");
  await dialog.getByLabel("Budget (₹)").fill("25000");
  await dialog.getByLabel("Temperature").selectOption("Warm");
  await dialog.getByLabel("Next call").fill("2027-01-15");
  await dialog.getByLabel("VIP").check();
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: /Kavya Iyer/ }).click();
  await expect(page.getByLabel("Budget (₹)")).toHaveValue("25000");
  await expect(page.getByLabel("Temperature")).toHaveValue("Warm");
  await expect(page.getByLabel("Next call")).toHaveValue("2027-01-15");
  await expect(page.getByLabel("VIP")).toBeChecked();

  // The CSV export: a column per field, and the day it was added in the account's time zone.
  const csv = async () => (await (await page.request.get(`/s/${subAccountId}/contacts/export`)).text()).replace(/^﻿/, "");
  const res = await page.request.get(`/s/${subAccountId}/contacts/export`);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  expect(res.headers()["content-disposition"]).toContain(`-contacts-${today}.csv`);
  const [head, row] = (await csv()).split("\r\n");
  expect(head).toMatch(/^First name,Last name,Email,Phone,Company,Tags,Source,Temperature,VIP,Next call,Budget,.*,Added,Other emails$/);
  const cells = row!.split(",");
  expect(cells.slice(0, 3)).toEqual(["Kavya", "Iyer", "kavya.iyer@e2e.test"]);
  expect(row).toContain("Warm");
  expect(cells.slice(-2)).toEqual([today, ""]);

  // Deleting a field removes it (and its values) everywhere.
  await page.goto(`/s/${subAccountId}/contacts/fields`);
  await page.getByRole("listitem").filter({ hasText: "VIP" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Delete/ }).last().click();
  await expect(page.getByRole("listitem").filter({ hasText: "VIP" })).toHaveCount(0);
  // The list drops the row as soon as the delete is sent; the export follows once it's done.
  await expect.poll(async () => (await csv()).split("\r\n")[0]).toMatch(/,Source,Temperature,Next call,Budget,/);
});
