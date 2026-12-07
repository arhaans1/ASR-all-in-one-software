import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Custom fields: a text-box list keeps one entry per line on the contact and in the CSV export", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Field lists");
  await page.goto(`/s/${subAccountId}/contacts/fields`);
  await page.getByRole("button", { name: "Add field" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Field name").fill("Branches");
  await add.getByLabel("Type").selectOption({ label: "Text-box list" });
  await expect(add.getByLabel("Choices")).toHaveCount(0);
  await add.getByRole("button", { name: "Add field" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "Branches" }).first()).toContainText("Text-box list");

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Meena");
  await dialog.getByLabel("Email", { exact: true }).fill("meena.list@e2e.test");
  await expect(dialog.getByLabel("Branches")).toHaveAccessibleDescription("One entry per line, up to 20.");
  await dialog.getByLabel("Branches").fill("Anna Nagar\n\nAdyar\nAnna Nagar");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();

  const stored = async () =>
    (await db`select custom_fields -> 'branches' as v from contacts where sub_account_id = ${subAccountId} and email = 'meena.list@e2e.test'`)[0]?.v;
  await expect.poll(stored).toEqual(["Anna Nagar", "Adyar"]);

  await page.getByRole("link", { name: /Meena/ }).click();
  await expect(page.getByLabel("Branches")).toHaveValue("Anna Nagar\nAdyar");
  await page.getByLabel("Branches").fill("Anna Nagar\nAdyar\nVelachery");
  await page.locator("form").filter({ has: page.getByLabel("Branches") }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(stored).toEqual(["Anna Nagar", "Adyar", "Velachery"]);

  const csv = (await (await page.request.get(`/s/${subAccountId}/contacts/export`)).text()).replace(/^﻿/, "");
  const [head, row] = csv.split("\r\n");
  expect(head).toContain("Branches");
  expect(row).toContain('"Anna Nagar, Adyar, Velachery"');
});
