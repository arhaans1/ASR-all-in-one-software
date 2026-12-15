import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/CONVERSATIONS.md "Request a payment": a one-line invoice for any amount, marked sent, with its link in the reply.
test("Conversations: Request payment makes an invoice and puts its payment link in the reply", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PayDesk");
  const [sub] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  const agencyId = sub!.agency_id as string;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email, phone) values (${agencyId}, ${subAccountId}, 'Meera', ${`${unique("meera")}@gmail.com`}, '+919811111111') returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  await expect(page.getByLabel("Send as")).toHaveValue("email");

  // No gateway yet: the form says the invoice can't be paid online and links to the gateways.
  await page.getByRole("button", { name: "Request payment" }).click();
  await expect(page.getByText("No payment gateway is connected, so this invoice can't be paid online")).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect a gateway under Payments" })).toHaveAttribute("href", `/s/${subAccountId}/payments/gateways`);
  await db`insert into payment_accounts (agency_id, sub_account_id, provider, public_key, encrypted_secret, key_hint) values (${agencyId}, ${subAccountId}, 'razorpay', 'rzp_test_x', 'x', '…x')`;
  await page.reload();

  await page.getByLabel("Message").fill("Hi Meera,");
  await page.getByRole("button", { name: "Request payment" }).click();
  const form = page.getByRole("group", { name: "Request payment" });
  await expect(form.getByText("No payment gateway is connected")).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Add payment link" })).toBeDisabled();
  await form.getByLabel("What it's for").fill("Coaching call");
  await form.getByLabel("Amount (₹)").fill("2000");
  await form.getByRole("button", { name: "Add payment link" }).click();
  await expect(form).toHaveCount(0);

  const doc = await eventually(async () => (await db`select id, number, status, kind, gst_mode, payment_link, total from billing_documents where contact_id = ${contact!.id}`)[0], "the invoice");
  expect(doc).toMatchObject({ kind: "invoice", status: "sent", gst_mode: "non_gst", payment_link: true, total: 200000 });
  await expect(page.getByText(`Invoice ${doc!.number} made and marked sent`)).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(page.getByLabel("Message")).toHaveValue(new RegExp(`^Hi Meera,\\nHere is your payment link for Coaching call \\(₹2,000\\.00\\): ${origin.replace(/[.:/]/g, "\\$&")}/doc/\\S+$`));

  await expect(page.getByLabel("Subject")).toHaveValue("Payment request: Coaching call");

  // The link opens the invoice for the contact, with Pay online.
  const link = (await page.getByLabel("Message").inputValue()).split(" ").pop()!;
  const visitor = await page.context().browser()!.newPage();
  await visitor.goto(link);
  await expect(visitor.getByText("Coaching call").first()).toBeVisible();
  await expect(visitor.getByRole("button", { name: /Pay/ }).first()).toBeVisible();
  await visitor.close();

  // Not on internal notes.
  await page.getByLabel("Send as").selectOption("note");
  await expect(page.getByRole("button", { name: "Request payment" })).toHaveCount(0);
});
