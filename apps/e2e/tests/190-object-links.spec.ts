import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md "Custom objects": Import CSV (contacts linked by email / phone), and records linked to deals and
// companies, shown on the record, the company page and the deal's panel on the board.
test("custom objects: import records from CSV, link a deal and a company, see them from both sides", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ObjLinks");
  const fields = [
    { key: "premium", label: "Premium", type: "monetary", options: [] },
    { key: "plan", label: "Plan", type: "select", options: ["Health", "Life"] },
  ];
  const [obj] = await db<{ id: string }[]>`insert into custom_objects (agency_id, sub_account_id, key, name, plural_name, primary_label, fields)
    values (${agencyId}, ${subAccountId}, 'policy', 'Policy', 'Policies', 'Policy number', ${db.json(fields)}) returning id`;
  const [asha] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', 'asha.objlinks@example.com') returning id`;
  await db`insert into contacts (agency_id, sub_account_id, first_name, phone) values (${agencyId}, ${subAccountId}, 'Ravi', '+919812345678')`;
  const [pipeline] = await db<{ id: string }[]>`select id from pipelines where sub_account_id = ${subAccountId}`;
  const [stage] = await db<{ id: string }[]>`select id from pipeline_stages where pipeline_id = ${pipeline!.id} order by position limit 1`;
  const [deal] = await db<{ id: string }[]>`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
    values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage!.id}, ${asha!.id}, 'Family cover', 24000) returning id`;
  const [company] = await db<{ id: string }[]>`insert into companies (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Rao Traders') returning id`;

  // Import: three rows, one skipped (a plan that isn't a choice), two linked to contacts.
  await page.goto(`/s/${subAccountId}/contacts/objects/${obj!.id}`);
  await page.getByRole("button", { name: "Import CSV" }).click();
  const dialog = page.getByRole("dialog");
  const csv = ["Policy number,Premium,Plan,Contact email,Phone,Agent", "POL-1,12000,Health,asha.objlinks@example.com,,Meena", "POL-2,8000,Life,,98123 45678,", "POL-3,5000,Gold,,,", ""].join("\r\n");
  await dialog.getByLabel("CSV file").setInputFiles({ name: "policies.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(dialog.getByText("3 rows in policies.csv")).toBeVisible();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  const result = dialog.locator("[data-import-result]");
  await expect(result).toContainText("Added 2 records, 2 linked to a contact.");
  await expect(result).toContainText("Left out (no matching field): Agent.");
  await expect(result).toContainText("Line 4:");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "POL-1", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "POL-3", exact: true })).toHaveCount(0);
  // Export CSV downloads the same columns (so the file imports back).
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export CSV" }).click();
  const file = await (await download).path();
  const text = (await import("node:fs")).readFileSync(file!, "utf8");
  expect(text.split("\r\n")[0]).toBe("\uFEFFPolicy number,Premium,Plan,Contact email,Contact phone,Contacts,Added");
  expect(text).toContain("POL-1,12000,Health,asha.objlinks@example.com,,Asha,");

  // Link the deal and the company from the record's page.
  await page.getByRole("link", { name: "POL-1", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Contacts (1)" })).toBeVisible();
  await page.getByRole("button", { name: "Link deal" }).click();
  await page.getByRole("dialog").getByLabel("Deal").selectOption({ label: "Family cover (Asha)" });
  await page.getByRole("dialog").getByRole("button", { name: "Link", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Deals (1)" })).toBeVisible();
  await page.getByRole("button", { name: "Link company" }).click();
  await page.getByRole("dialog").getByLabel("Company").selectOption({ label: "Rao Traders" });
  await page.getByRole("dialog").getByRole("button", { name: "Link", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Companies (1)" })).toBeVisible();
  const [links] = await db<{ deals: number; companies: number }[]>`select
    (select count(*)::int from custom_object_record_deals where opportunity_id = ${deal!.id}) as deals,
    (select count(*)::int from custom_object_record_companies where company_id = ${company!.id}) as companies`;
  expect(links).toEqual({ deals: 1, companies: 1 });

  // The company page lists the record.
  await page.locator("[data-record-companies]").getByRole("link", { name: "Rao Traders" }).click();
  await expect(page.locator("[data-company-records]").getByRole("link", { name: "POL-1" })).toBeVisible();

  // The deal link opens the board with the deal's panel, which shows the record; unlink it there.
  await page.goBack();
  await page.locator("[data-record-deals]").getByRole("link", { name: "Family cover" }).click();
  const records = page.locator("[data-deal-records]");
  await expect(records.getByRole("link", { name: "POL-1" })).toBeVisible();
  await records.getByRole("button", { name: "Unlink POL-1" }).click();
  await expect(records.getByText("No records linked to this deal.")).toBeVisible();
  await expect.poll(async () => (await db`select 1 from custom_object_record_deals where opportunity_id = ${deal!.id}`).length).toBe(0);
});
