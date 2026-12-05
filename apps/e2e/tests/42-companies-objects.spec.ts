import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("companies, duplicate merge and custom objects: from an import to linked records", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Records");
  const u = unique("co");
  const mail = (name: string) => `${name}.${u}@gmail.com`;
  const csv = [
    "Name,Email,Company,Tags",
    `Asha Rao,${mail("asha")},Smile Dental Supplies,`,
    `Ravi Kumar,${mail("ravi")},smile dental supplies,`,
    `Meena Pillai,${mail("meena")},Bright Labs,`,
    `Kiran Shah,${mail("kiran")},,`,
    `Asha Rao,${mail("asha2")},,vip`,
    "",
  ].join("\r\n");
  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: /^Import 5 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // Companies: one per typed name (case ignored), with their contacts.
  await page.goto(`/s/${subAccountId}/contacts/companies`);
  await expect(page.getByText("No companies yet")).toBeVisible();
  await page.getByRole("button", { name: "Add from contacts" }).click();
  const row = (name: string) => page.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
  await expect(row("Smile Dental Supplies")).toBeVisible();
  await expect(row("Smile Dental Supplies").getByRole("cell").nth(2)).toHaveText("2");
  await expect(row("Bright Labs").getByRole("cell").nth(2)).toHaveText("1");
  await expect(page.getByRole("link", { name: "smile dental supplies", exact: true })).toHaveCount(0);

  // Billing details only: they show, and the card doesn't also say "No details yet".
  await row("Smile Dental Supplies").getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Smile Dental Supplies" })).toBeVisible();
  await expect(page.getByText("No details yet.")).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByText("GSTIN 29ABCDE1234F1ZW · Karnataka")).toBeVisible();
  await expect(page.getByText("No details yet.")).toHaveCount(0);

  // Add Kiran, remove Ravi.
  await page.getByRole("button", { name: "Add contact" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Contact").selectOption({ label: `Kiran Shah (${mail("kiran")})` });
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("heading", { name: "Contacts (3)" })).toBeVisible();
  await page.getByRole("button", { name: "Remove Ravi Kumar from this company" }).click();
  await expect(page.getByRole("heading", { name: "Contacts (2)" })).toBeVisible();
  const [kiran] = await db`select company_name, company_id from contacts where email = ${mail("kiran")}`;
  expect(kiran!.company_name).toBe("Smile Dental Supplies");
  const [ravi] = await db`select company_id from contacts where email = ${mail("ravi")}`;
  expect(ravi!.company_id).toBeNull();

  // Duplicates: the two Asha Raos merge into the one at the company, keeping the other's tag.
  await page.goto(`/s/${subAccountId}/contacts/duplicates`);
  const group = page.locator("div.rounded-xl").filter({ hasText: "Same name: Asha Rao" }).last();
  await expect(group).toBeVisible();
  await group.locator("label").filter({ hasText: mail("asha") }).locator("input[type=radio]").check();
  await group.getByRole("button", { name: "Merge 2 into one" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByText("No duplicates found")).toBeVisible();
  const ashas = await db`select email, tags, company_id from contacts where sub_account_id = ${subAccountId} and first_name = 'Asha'`;
  expect(ashas).toHaveLength(1);
  expect(ashas[0]!.email).toBe(mail("asha"));
  expect(ashas[0]!.tags).toContain("vip");
  expect(ashas[0]!.company_id).not.toBeNull();

  // Custom objects: Properties with fields, a record linked to Meena.
  await page.goto(`/s/${subAccountId}/contacts/objects`);
  await page.getByRole("button", { name: "New object" }).first().click();
  const obj = page.getByRole("dialog");
  await obj.getByLabel("Name (one)").fill("Property");
  await obj.getByLabel("Name (many)").fill("Properties");
  await obj.getByLabel("What each record is called").fill("Address");
  await obj.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Properties" })).toBeVisible();
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Field name").last().fill("Bedrooms");
  await page.getByLabel("Type").last().selectOption("number");
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Field name").last().fill("Status");
  await page.getByLabel("Type").last().selectOption("select");
  await page.getByLabel("Choices (one per line)").fill("For sale\nSold");
  await page.getByRole("button", { name: "Save fields" }).click();
  await expect(page.getByText("Fields saved.")).toBeVisible();
  await expect(page.getByText("Fields (3)")).toBeVisible();

  await page.getByRole("button", { name: "Add property" }).first().click();
  const rec = page.getByRole("dialog");
  await rec.getByLabel("Address").fill("12 MG Road, Bengaluru");
  await rec.getByLabel("Bedrooms").fill("3");
  await rec.getByLabel("Status").selectOption("For sale");
  await rec.getByRole("button", { name: "Add", exact: true }).click();
  await expect(rec).toBeHidden();
  await page.goto(`/s/${subAccountId}/contacts/objects`);
  await page.getByRole("link", { name: "Properties" }).click();
  const prop = page.getByRole("row").filter({ has: page.getByRole("link", { name: "12 MG Road, Bengaluru" }) });
  await expect(prop).toContainText("3");
  await expect(prop).toContainText("For sale");

  await prop.getByRole("link").click();
  await page.getByRole("button", { name: "Link contact" }).click();
  const link = page.getByRole("dialog");
  await link.getByLabel("Contact").selectOption({ label: `Meena Pillai (${mail("meena")})` });
  await link.getByRole("button", { name: "Link", exact: true }).click();
  await expect(link).toBeHidden();
  await expect(page.getByRole("heading", { name: "Contacts (1)" })).toBeVisible();

  // Meena's page lists the property.
  const [meena] = await db`select id from contacts where email = ${mail("meena")}`;
  await page.goto(`/s/${subAccountId}/contacts/${meena!.id}`);
  await expect(page.getByRole("link", { name: /12 MG Road, Bengaluru/ })).toBeVisible();
  expect((await db`select count(*)::int n from custom_object_record_contacts where contact_id = ${meena!.id}`)[0]!.n).toBe(1);
});
