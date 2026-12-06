import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

test("recurring invoices: set one up from an invoice template, the tick makes and emails the invoice, pause, resume, remove", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Recurring");

  const email = `${unique("meera")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Meera");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // No invoice templates yet: the page says to save one first.
  await page.goto(`/s/${subAccountId}/payments/documents/recurring`);
  await expect(page.getByText("No recurring invoices yet")).toBeVisible();
  await expect(page.getByText(/First save an invoice as a template/)).toBeVisible();

  // A non-GST invoice template with merge fields (the template flow itself is covered by 103).
  const lines = [{ name: "Social media for {{contact.first_name | you}}", qty: 1, unitPrice: 2_500_000, rate: 0 }];
  await db`insert into billing_document_templates (agency_id, sub_account_id, kind, name, title, gst_mode, lines, due_days)
    select agency_id, id, 'invoice', 'Monthly retainer', 'Retainer for {{right_now.month_name}}', 'non_gst', ${db.json(lines)}, 15 from sub_accounts where id = ${subAccountId}`;

  await page.reload();
  await page.getByRole("button", { name: "New recurring invoice" }).first().click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByLabel("Invoice template")).toHaveValue(/[0-9a-f-]{36}/);
  await dlg.getByLabel("Client", { exact: true }).selectOption(contact.id);
  await dlg.getByLabel("Every", { exact: true }).fill("1");
  await dlg.getByLabel("Period").selectOption("month");
  await dlg.getByLabel("Stop after").fill("2");
  await expect(dlg.getByLabel(/Email each invoice to the client automatically/)).toBeChecked();
  await dlg.getByRole("button", { name: "Start" }).click();
  await expect(dlg).toBeHidden();
  const row = page.locator('[data-recurring-row^="Meera"]');
  await expect(row).toContainText("Every month");
  await expect(row).toContainText("0 of 2");
  const created = (await db<{ id: string; next_on: string }[]>`select id, next_on::text from billing_recurring_invoices where sub_account_id = ${subAccountId}`)[0]!;
  expect(created.next_on).toBe(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
  // Invoices are made from 9 am in the account's time zone: run the test in a zone where it's day now, dated its today.
  const hour = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const zone = ["Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Auckland", "Asia/Tokyo", "Europe/London", "America/New_York", "Pacific/Honolulu"].find((z) => hour(z) >= 9 && hour(z) <= 22)!;
  const zoneToday = new Date().toLocaleDateString("en-CA", { timeZone: zone });
  await db`update sub_accounts set timezone = ${zone} where id = ${subAccountId}`;
  await db`update billing_recurring_invoices set start_on = ${zoneToday}, next_on = ${zoneToday} where id = ${created.id}`;
  const rec = { id: created.id, next_on: zoneToday };

  // The tick makes today's invoice for Meera, sent, with merge fields filled, and emails her the link.
  await tick();
  const doc = await eventually(
    async () => (await db<{ id: string; number: string; status: string; title: string; lines: { name: string }[]; total: number; contact_id: string }[]>`select id, number, status, title, lines, total, contact_id from billing_documents where recurring_id = ${rec.id}`)[0],
    "the invoice",
  );
  const month = new Date(`${zoneToday}T12:00:00Z`).toLocaleString("en-IN", { month: "long", timeZone: "UTC" });
  expect(doc).toMatchObject({ status: "sent", title: `Retainer for ${month}`, total: 2_500_000, contact_id: contact.id });
  expect(doc.lines[0]!.name).toBe("Social media for Meera");
  await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(email) && JSON.stringify(r.body).includes(doc.number)), "the invoice email");
  // Each invoice is made once: another tick doesn't make a second one today.
  await tick();
  expect((await db<{ n: number }[]>`select count(*)::int as n from billing_documents where recurring_id = ${rec.id}`)[0]!.n).toBe(1);

  await page.reload();
  await expect(row).toContainText("1 of 2");
  await expect(row.getByRole("link", { name: doc.number })).toBeVisible();

  // Pause, then resume: back to its next date.
  await row.getByRole("button", { name: "Pause" }).click();
  await expect(row.getByText("Paused")).toBeVisible();
  await row.getByRole("button", { name: "Resume" }).click();
  await expect(row.getByText("Paused")).toBeHidden();
  const after = (await db<{ status: string; next_on: string }[]>`select status, next_on::text from billing_recurring_invoices where id = ${rec.id}`)[0]!;
  expect(after.status).toBe("active");
  expect(after.next_on > rec.next_on).toBe(true);

  // Removed: gone from the list; the invoice it made stays.
  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: /Remove recurring invoice for Meera/ }).click();
  await expect(page.getByText("No recurring invoices yet")).toBeVisible();
  expect((await db<{ n: number }[]>`select count(*)::int as n from billing_documents where id = ${doc.id}`)[0]!.n).toBe(1);
});
