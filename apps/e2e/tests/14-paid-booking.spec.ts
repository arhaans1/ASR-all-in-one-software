import { expect, test } from "@playwright/test";
import { gatewayWindows, inWindow, lastWindow } from "./gateway-windows";
import { db, newWorkspace, nextDay, unique, openBooking } from "./helpers";

test("paid booking: the slot is held while the visitor pays on Razorpay, then confirmed; tagged contacts can't book", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Paid");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e789");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Consultation fee");
  await dialog.getByLabel("Price", { exact: true }).fill("500");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Consultation fee'`;

  // A contact tagged "disqualified".
  const blockedEmail = `${unique("dq")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Ramesh");
  await dialog.getByLabel("Email").fill(blockedEmail);
  await dialog.getByLabel("Tags").fill("disqualified");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();

  // A calendar paid with that product, refusing contacts tagged "disqualified".
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Paid consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Payment").selectOption(product!.id);
  await page.getByLabel("Don't allow online booking for contacts tagged").fill("disqualified");
  await page.getByLabel("Don't allow online booking for contacts tagged").blur();
  await page.getByRole("button", { name: "Save changes" }).first().click();
  await expect(page.getByRole("button", { name: "Saved" }).first()).toBeVisible();
  await expect.poll(async () => (await db`select product_id from calendars where id = ${calendarId}`)[0]!.product_id).toBe(product!.id);

  // The tagged contact is refused.
  const blocked = await browser.newPage();
  await openBooking(blocked, calendarId);
  await blocked.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await blocked.getByLabel("Your name").fill("Ramesh");
  await blocked.getByLabel("Email").fill(blockedEmail.toUpperCase());
  await blocked.getByRole("button", { name: /Confirm booking|Continue to payment|Pay/ }).click();
  await expect(blocked.getByText("We can't take this booking online. Please contact us directly.")).toBeVisible();
  expect((await db`select count(*)::int n from appointments where calendar_id = ${calendarId}`)[0]!.n).toBe(0);

  // A visitor picks a time and is sent to pay; the time is held meanwhile.
  const visitor = await browser.newPage();
  await gatewayWindows(visitor);
  const email = `${unique("payer")}@gmail.com`;
  await openBooking(visitor, calendarId);
  const slots = visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });
  await expect(slots.first()).toBeVisible();
  // Late in the day (2-hour notice) today may have one time left: use the first day with two, and remember it.
  while ((await slots.count()) < 2) await nextDay(visitor);
  const day = (await visitor.getByRole("button", { name: /^\w{3}, \d{1,2} \w{3}$/, pressed: true }).getAttribute("aria-label"))!;
  const chosen = (await slots.nth(1).textContent())!.trim();
  await slots.nth(1).click();
  await visitor.getByLabel("Your name").fill("Lakshmi Nair");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 44444");
  await visitor.getByRole("button", { name: /Confirm booking|Continue to payment|Pay/ }).click();
  // Razorpay's window opens on the booking page. Closed: the time is still theirs, and the same payment opens again.
  const first = (await lastWindow(visitor)).options;
  expect(first).toMatchObject({ amount: 50_000, currency: "INR", prefill: { name: "Lakshmi Nair", email, contact: "+919845044444" } });
  await inWindow(visitor, "Close").click();
  await expect(visitor.getByRole("alert").first()).toContainText("You closed the payment window");
  await visitor.getByRole("button", { name: /Confirm booking|Continue to payment|Pay/ }).click();
  expect((await lastWindow(visitor)).options.order_id).toBe(first.order_id);
  const [held] = await db`select a.id, a.status from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(held).toMatchObject({ status: "pending_payment" });
  const other = await browser.newPage();
  await openBooking(other, calendarId);
  // The same day as the visitor's, so the held time would be listed there if it weren't held.
  // (In a later month when the visitor's day was: the month calendar starts at the first open day.)
  while (!(await other.getByRole("button", { name: day, exact: true }).count())) await other.getByRole("button", { name: "Next month" }).click();
  await other.getByRole("button", { name: day, exact: true }).click();
  await expect(other.getByRole("button", { name: day, exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(other.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first()).toBeVisible();
  await expect(other.getByRole("button", { name: chosen, exact: true })).toHaveCount(0);

  // Paid → booked, with a paid order.
  await inWindow(visitor, "Pay").click();
  await visitor.waitForURL((u) => !u.pathname.startsWith(`/book/${calendarId}`));
  await expect(visitor.getByText(/You're booked|booked|thank|paid/i).first()).toBeVisible();
  await expect.poll(async () => (await db`select status from appointments where id = ${held!.id}`)[0]!.status).toBe("booked");
  const [order] = await db`select o.status, o.amount from orders o join contacts c on c.id = o.contact_id where o.sub_account_id = ${subAccountId} and c.email = ${email}`;
  expect(order).toMatchObject({ status: "paid", amount: 50000 });

  // Staff see it as booked in the appointment list.
  await page.goto(`/s/${subAccountId}/calendars?tab=list&q=Lakshmi`);
  await expect(page.getByText("Lakshmi Nair").first()).toBeVisible();
});
