import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

const inDays = (n: number) => new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);

test("invoices: a payment schedule, a part payment, payment reminders and the Overdue badge", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Parts");
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Parts Studio Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("998314");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  // Payment reminders: off until turned on; the days are picked.
  await page.goto(`/s/${subAccountId}/payments/documents/settings`);
  const reminders = page.locator("[data-reminder-settings]");
  await expect(reminders.getByLabel("Send payment reminders for unpaid invoices")).not.toBeChecked();
  await reminders.getByLabel("Send payment reminders for unpaid invoices").check();
  await reminders.getByLabel("1 day before").check();
  await reminders.getByLabel("7 days after").uncheck();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.reload();
  await expect(reminders.getByLabel("Send payment reminders for unpaid invoices")).toBeChecked();
  await expect(reminders.getByLabel("1 day before")).toBeChecked();
  await expect(reminders.getByLabel("7 days after")).not.toBeChecked();

  const email = `${unique("ravi")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Ravi");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // An invoice of ₹11,800 split 30% now and 70% later.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("invoice");
  await nd.getByLabel("Client").selectOption(contact.id);
  await nd.getByLabel("Title").fill("Website build");
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 item").fill("Website");
  await page.getByLabel("Line 1 unit price in rupees").fill("10000");
  await page.getByLabel("Line 1 GST rate").selectOption("18");
  const schedule = page.locator("[data-schedule-editor]");
  await schedule.getByRole("button", { name: "Split into parts" }).click();
  await schedule.getByLabel("Part 1 percent").fill("30");
  await schedule.getByLabel("Part 2 percent").fill("70");
  await schedule.getByLabel("Part 1 due date").fill(inDays(0));
  await schedule.getByLabel("Part 2 due date").fill(inDays(10));
  await expect(page.getByLabel(/^Send payment reminders/)).toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect
    .poll(async () => (await db<{ payment_schedule: { percent: number }[] | null; total: number }[]>`select payment_schedule, total from billing_documents where id = ${id}`)[0])
    .toMatchObject({ total: 1_180_000, payment_schedule: [{ percent: 30 }, { percent: 70 }] });

  // Sent: the advance (₹3,540) is what's due now, and it's what the payment dialog suggests.
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const box = page.getByRole("textbox", { name: "Link to copy" });
  await expect(box).toHaveValue(/\/doc\//);
  await page.getByRole("button", { name: "Record a payment" }).click();
  const pay = page.getByRole("dialog", { name: "Record a payment" });
  await expect(pay.getByLabel("Amount (₹)")).toHaveValue("3540.00");
  await pay.getByLabel("Reference").fill("UPI-1");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay).toBeHidden();
  await expect(page.locator("[data-document-payments]")).toContainText("₹3,540.00");
  await expect(page.getByText(/₹3,540\.00\s*paid of ₹11,800\.00/)).toBeVisible();
  await expect(page.getByText("Part paid").first()).toBeVisible();
  // The reminders card: the balance's due date and the days they go.
  const card = page.locator("[data-document-reminders]");
  await expect(card).toContainText("Due");
  await expect(card).toContainText("3 days before, 1 day before, on the due date, 3 days after");

  // The client sees the schedule and what's been paid.
  const client = await (await browser.newContext()).newPage();
  await client.goto(await box.inputValue());
  await expect(client.locator("[data-payment-schedule]")).toContainText("₹8,260.00");
  await expect(client.getByText("Paid so far")).toBeVisible();
  await expect(client.getByText("Balance due")).toBeVisible();

  // Once the balance's date has passed, it's overdue.
  await db`update billing_documents set payment_schedule = jsonb_set(jsonb_set(payment_schedule, '{0,dueDate}', to_jsonb(${inDays(-5)}::text)), '{1,dueDate}', to_jsonb(${inDays(-2)}::text)) where id = ${id}`;
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await expect(page.getByRole("row", { name: /Website build/ }).getByText("Overdue")).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments/documents/${id}`);
  await expect(card).toContainText("Overdue: was due");
});
