import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("contacts: CSV import with messy rows, bulk tag, tag filter and a task", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Import");
  const u = unique("imp");
  const csv = [
    "Name,Email ID,Mobile No,Company,Tags",
    `Priya Sharma,priya.${u}@gmail.com,98100 11111,Sharma Dental,"lead, webinar"`,
    // Same email again, other case: one contact, not two.
    `Priya S,PRIYA.${u}@GMAIL.COM,,,vip`,
    `Rahul Verma,rahul.${u}@gmail.com,+91 98100 22222,,lead`,
    // Not an email: reported as a problem row.
    `Bad Row,not-an-email,,,`,
    // Phone only.
    `,,09810033333,,`,
    "",
  ].join("\r\n");

  await page.goto(`/s/${subAccountId}/contacts/import`);
  await page.waitForLoadState("networkidle"); // the file input only reacts once hydrated
  await page.getByLabel("CSV file").setInputFiles({ name: "leads.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByLabel("Field for column Name")).toHaveValue("fullName");
  await expect(page.getByLabel("Field for column Email ID")).toHaveValue("email");
  await expect(page.getByLabel("Field for column Mobile No")).toHaveValue("phone");
  await page.getByLabel("Tag everyone in this import").fill(`batch-${u}`);
  await page.getByRole("button", { name: /^Import 5 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();
  await expect(page.getByText(/Row 5/)).toBeVisible();

  const rows = await db`select first_name, last_name, email, phone, company_name, tags from contacts where sub_account_id = ${subAccountId} order by created_at`;
  const priya = rows.filter((r) => r.email === `priya.${u}@gmail.com`);
  expect(priya).toHaveLength(1);
  expect(priya[0]).toMatchObject({ first_name: "Priya", last_name: "Sharma", phone: "+919810011111", company_name: "Sharma Dental" });
  expect(priya[0]!.tags).toEqual(expect.arrayContaining(["lead", "webinar", `batch-${u}`]));
  const rahul = rows.find((r) => r.email === `rahul.${u}@gmail.com`);
  expect(rahul).toMatchObject({ first_name: "Rahul", last_name: "Verma", phone: "+919810022222" });
  expect(rows.find((r) => r.phone === "+919810033333")).toBeTruthy();
  expect(rows.find((r) => r.first_name === "Bad")).toBeUndefined();
  expect(rows).toHaveLength(3);

  // The "View imported contacts" link filters by the batch tag.
  await page.getByRole("link", { name: "View imported contacts" }).click();
  await expect(page.getByRole("link", { name: /Priya Sharma/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Rahul Verma/ })).toBeVisible();

  // Bulk: add a tag to Priya and Rahul.
  await page.getByLabel("Select Priya Sharma").check();
  await page.getByLabel("Select Rahul Verma").check();
  await page.getByRole("button", { name: "Add tag" }).click();
  await page.getByRole("dialog").getByLabel("Tag").fill("follow-up");
  await page.getByRole("dialog").getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  const tagged = await db`select email from contacts where sub_account_id = ${subAccountId} and 'follow-up' = any(tags) order by email`;
  expect(tagged.map((r) => r.email)).toEqual([`priya.${u}@gmail.com`, `rahul.${u}@gmail.com`]);

  // Tag filter.
  await page.goto(`/s/${subAccountId}/contacts?tag=webinar`);
  await expect(page.getByRole("link", { name: /Priya Sharma/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Rahul Verma/ })).toBeHidden();

  // A task on Priya, then done from the Tasks page.
  const [p] = await db`select id from contacts where email = ${`priya.${u}@gmail.com`}`;
  await page.goto(`/s/${subAccountId}/contacts/${p!.id}`);
  await page.getByRole("button", { name: "Add task" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Task").fill("Send the price list");
  await dialog.getByRole("button", { name: "Add task" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Send the price list", { exact: true })).toBeVisible(); // the Activity timeline says "Task added: …"
  await page.goto(`/s/${subAccountId}/contacts/tasks?who=all`);
  await expect(page.getByText("Send the price list")).toBeVisible();
  await page.getByLabel("Mark “Send the price list” done").click();
  await expect.poll(async () => (await db`select status from contact_tasks where contact_id = ${p!.id}`)[0]?.status).toBe("done");
  // Done tasks leave the Open view and show under Done.
  await expect(page.getByText("Send the price list")).toBeHidden();
  await page.getByRole("tab", { name: /^Done/ }).click();
  await expect(page.getByText("Send the price list")).toBeVisible();
});
