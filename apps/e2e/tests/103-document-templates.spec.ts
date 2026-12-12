import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("document templates: save a document as a template, start a new one from it for a contact, edit and remove it", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Templates");
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Template Studio Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("998314");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  const email = `${unique("meera")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Meera");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // No templates yet: the page says how to make one.
  await page.goto(`/s/${subAccountId}/payments/documents/templates`);
  await expect(page.getByText("No templates yet")).toBeVisible();

  // An invoice with a merge field in its line, saved as a template.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("invoice");
  await nd.getByLabel("Title").fill("Monthly retainer");
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 item").fill("Social media for {{contact.first_name | you}}");
  await page.getByLabel("Line 1 unit price in rupees").fill("25000");
  await page.getByLabel("Line 1 GST rate").selectOption("18");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.getByRole("button", { name: "Save as template" }).click();
  const save = page.getByRole("dialog", { name: "Save as template" });
  await expect(save.getByLabel("Template name")).toHaveValue("Monthly retainer");
  await save.getByRole("button", { name: "Save template" }).click();
  await expect(save).toBeHidden();
  await expect
    .poll(async () => (await db<{ name: string; kind: string; lines: { name: string; unitPrice: number }[] }[]>`select name, kind, lines from billing_document_templates where sub_account_id = ${subAccountId}`)[0])
    .toMatchObject({ name: "Monthly retainer", kind: "invoice", lines: [{ name: "Social media for {{contact.first_name | you}}", unitPrice: 2_500_000 }] });

  // Templates page → Use: a new invoice for Meera with the line filled for her.
  await page.goto(`/s/${subAccountId}/payments/documents/templates`);
  const row = page.locator('[data-template-row="Monthly retainer"]');
  await expect(row).toContainText("1 line");
  await row.getByRole("button", { name: "Use" }).click();
  const use = page.getByRole("dialog");
  await expect(use.getByLabel("Start from a template (optional)")).toHaveValue(/[0-9a-f-]{36}/);
  await use.getByLabel("Client").selectOption(contact.id);
  await use.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  await expect(page.getByLabel("Line 1 item")).toHaveValue("Social media for Meera");
  const made = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  expect((await db<{ kind: string; total: number; contact_id: string }[]>`select kind, total, contact_id from billing_documents where id = ${made}`)[0]).toMatchObject({ kind: "invoice", total: 2_950_000, contact_id: contact.id });

  // The New document dialog offers it too.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  await expect(page.getByRole("dialog").getByLabel("Start from a template (optional)").locator("option", { hasText: "Monthly retainer (invoice)" })).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Edit: renamed, due 15 days after.
  await page.goto(`/s/${subAccountId}/payments/documents/templates`);
  await row.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Name").fill("Retainer");
  await edit.getByLabel("Due (days after the document's date)").fill("15");
  await edit.getByRole("button", { name: "Save template" }).click();
  await expect(edit).toBeHidden();
  const renamed = page.locator('[data-template-row="Retainer"]');
  await expect(renamed).toContainText("15 days after");

  // Removed: gone from the list; the invoice made from it stays.
  page.once("dialog", (d) => d.accept());
  await renamed.getByRole("button", { name: "Remove template Retainer" }).click();
  await expect(page.getByText("No templates yet")).toBeVisible();
  expect((await db<{ n: number }[]>`select count(*)::int as n from billing_documents where id = ${made}`)[0]!.n).toBe(1);
});
