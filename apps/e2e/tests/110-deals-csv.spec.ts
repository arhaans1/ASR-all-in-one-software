import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/CONTACTS.md "Import and export deals": a CSV of deals into a pipeline, contacts matched or added, and back out.
test("Deals: CSV import into a pipeline (contacts matched or added, stages by name) and CSV export", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "DealsCsv");
  const u = unique("deal");
  await db`insert into contacts (agency_id, sub_account_id, first_name, email, phone)
    values (${agencyId}, ${subAccountId}, 'Priya', ${`priya.${u}@gmail.com`}, '+919810011111')`;
  const csv = [
    "Opportunity Name,Pipeline Stage,Status,Lead Value,Contact Name,Email,Phone",
    // Priya by phone, typed without the country code.
    `Website redesign,Qualified,Open,"₹45,000",,,98100 11111`,
    // A new contact; no stage → the first stage.
    `Coaching,,Won,25000,Rahul Verma,rahul.${u}@gmail.com,`,
    // No such stage: a problem row.
    `Logo,Closed,Open,5000,,priya.${u}@gmail.com,`,
    "",
  ].join("\r\n");

  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("link", { name: "Import" }).click();
  await expect(page).toHaveURL(/\/opportunities\/import\?pipeline=/);
  await page.waitForLoadState("networkidle"); // the file input only reacts once hydrated
  await page.getByLabel("CSV file").setInputFiles({ name: "deals.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByLabel("Field for column Opportunity Name")).toHaveValue("title");
  await expect(page.getByLabel("Field for column Pipeline Stage")).toHaveValue("stage");
  await expect(page.getByLabel("Field for column Lead Value")).toHaveValue("value");
  await expect(page.getByLabel("Field for column Phone")).toHaveValue("phone");
  await expect(page.locator("[data-deal-import-stages]")).toContainText("Rows without a stage go to New lead");
  await page.getByRole("button", { name: /^Import 3 deals$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();
  await expect(page.locator('[data-stat="Deals added"]')).toContainText("2");
  await expect(page.locator('[data-stat="Contacts added"]')).toContainText("1");
  await expect(page.locator("[data-deal-import-errors]")).toContainText('Sales pipeline has no stage called "Closed".');

  const deals = await db`select o.title, o.value, o.status, s.name as stage, c.first_name
    from opportunities o join pipeline_stages s on s.id = o.stage_id join contacts c on c.id = o.contact_id
    where o.sub_account_id = ${subAccountId} order by o.title`;
  expect(deals).toEqual([
    { title: "Coaching", value: "25000.00", status: "won", stage: "New lead", first_name: "Rahul" },
    { title: "Website redesign", value: "45000.00", status: "open", stage: "Qualified", first_name: "Priya" },
  ]);

  // Back on the board, the deal is there; Export downloads the open deals of the pipeline.
  await page.getByRole("link", { name: "Open Sales pipeline" }).click();
  await expect(page.getByText("Website redesign")).toBeVisible();
  const href = await page.locator("[data-deal-export]").getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-disposition"]).toMatch(/-deals-\d{4}-\d{2}-\d{2}\.csv/);
  const text = await res.text();
  expect(text).toContain("Deal name,Pipeline,Stage,Status,Value,Currency,Lost reason,Contact name,Email,Phone,Company,Owner");
  expect(text).toContain(`Website redesign,Sales pipeline,Qualified,Open,45000,INR,,Priya,priya.${u}@gmail.com,+919810011111`);
  expect(text).not.toContain("Coaching"); // won, and the board shows open deals

  const won = await page.request.get(href!.replace("status=open", "status=won"));
  expect(await won.text()).toContain(`Coaching,Sales pipeline,New lead,Won,25000,INR,,Rahul Verma,rahul.${u}@gmail.com`);
});
