import { expect, test, type Page } from "@playwright/test";
import { gatewayWindows, inWindow, lastWindow } from "./gateway-windows";
import { db, eventually, newWorkspace, mailText, sentTo, tick, unique } from "./helpers";

async function clientLink(page: Page) {
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const box = page.getByRole("textbox", { name: "Link to copy" });
  await expect(box).toHaveValue(/\/doc\//);
  return box.inputValue();
}

test("documents: a proposal is accepted, the contract signed, and its invoice paid online; the paid invoice is emailed", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Studio");

  // GST profile and Razorpay (test keys checked against the mock).
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Studio Clinic Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("998314");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  const rzp = page.getByRole("dialog");
  await rzp.getByLabel("Key id").fill("rzp_test_e2e123");
  await rzp.getByLabel("Key secret").fill("e2e_test_secret");
  await rzp.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await rzp.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();

  // The client.
  const email = `${unique("client")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Vikram");
  await add.getByLabel("Last name").fill("Rao");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();

  // 1. A proposal: one line of ₹50,000 + 18% GST.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("proposal");
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the client contact");
  await nd.getByLabel("Client").selectOption(contact.id);
  await nd.getByLabel("Title").fill("Website redesign");
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const proposalId = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: /Add (a )?line/ }).click();
  await page.getByLabel("Line 1 item").fill("Website redesign");
  await page.getByLabel("Line 1 quantity").fill("1");
  await page.getByLabel("Line 1 unit price in rupees").fill("50000");
  await page.getByLabel("Line 1 GST rate").selectOption("18");
  await page.getByLabel("Proposal text").fill("Five pages, mobile first, in four weeks.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select total from billing_documents where id = ${proposalId}`)[0]!.total).toBe(5_900_000);

  const client = await browser.newPage();
  await gatewayWindows(client);
  await client.goto(await clientLink(page));
  await expect(client.getByText("Five pages, mobile first, in four weeks.")).toBeVisible();
  await expect(client.getByText(/59,000/).first()).toBeVisible();
  await client.getByLabel("Your full name").fill("Vikram Rao");
  const agree = client.getByRole("checkbox");
  if (await agree.count()) await agree.check();
  await client.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(client.getByText("Accepted. Thank you!")).toBeVisible();
  await expect.poll(async () => (await db`select status from billing_documents where id = ${proposalId}`)[0]!.status).toBe("accepted");

  // 2. The contract from it, signed with a drawn signature.
  await page.reload();
  await page.getByRole("button", { name: "Make contract" }).click();
  await page.waitForURL((u) => /documents\/[0-9a-f-]{36}/.test(u.pathname) && !u.pathname.includes(proposalId));
  const contractId = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  expect((await db`select kind, total, requires_signature from billing_documents where id = ${contractId}`)[0]).toMatchObject({ kind: "contract", total: 5_900_000, requires_signature: true });
  await page.getByLabel(/Add a Razorpay payment link/).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select payment_link from billing_documents where id = ${contractId}`)[0]?.payment_link).toBe(true);

  await client.goto(await clientLink(page));
  await client.getByLabel("Your full name").fill("Vikram Rao");
  const pad = client.getByRole("img", { name: /Signature box/ });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await client.mouse.move(box.x + 20, box.y + box.height / 2);
  await client.mouse.down();
  await client.mouse.move(box.x + box.width / 2, box.y + 15, { steps: 8 });
  await client.mouse.move(box.x + box.width - 20, box.y + box.height - 15, { steps: 8 });
  await client.mouse.up();
  if (await client.getByRole("checkbox").count()) await client.getByRole("checkbox").check();
  await client.getByRole("button", { name: "Sign", exact: true }).click();
  await expect(client.getByText("Signed. Thank you!")).toBeVisible();
  const signed = (await db`select status, signer_name, signature from billing_documents where id = ${contractId}`)[0]!;
  expect(signed).toMatchObject({ status: "signed", signer_name: "Vikram Rao" });
  expect(String(signed.signature ?? "").length).toBeGreaterThan(10);

  // 3. The client pays the signed contract online; its invoice is made, paid, and emailed by the jobs tick.
  await client.reload();
  await client.getByRole("button", { name: /Pay ₹59,000\.00 online/ }).click();
  // Razorpay's window opens on the document.
  expect((await lastWindow(client)).options).toMatchObject({ amount: 5_900_000, currency: "INR" });
  await inWindow(client, "Pay").click();
  await client.waitForURL(/\/pay\/return/);
  const invoice = await eventually(async () => (await db`select id, status, number, paid_at, payment_method from billing_documents where source_document_id = ${contractId} and kind = 'invoice'`)[0], "the paid invoice");
  expect(invoice).toMatchObject({ status: "paid", payment_method: "razorpay" });
  await tick();
  const mail = await eventually(async () => (await sentTo("ses")).find((r) => mailText(r).includes(email) && mailText(r).includes(invoice.number)), "the paid-invoice email");
  // With the paid invoice attached as a PDF (docs/DOCUMENTS.md "PDF files").
  expect(mailText(mail)).toContain(`Invoice-${String(invoice.number).replace(/[^\w-]+/g, "-")}.pdf`);

  // Staff see it paid, and the contact has the three documents.
  await page.goto(`/s/${subAccountId}/payments/documents/${invoice.id}`);
  await expect(page.getByText(/₹59,000\.00 paid/)).toBeVisible();
  const docs = await db`select kind, status from billing_documents where sub_account_id = ${subAccountId} order by created_at`;
  expect(docs.map((d) => `${d.kind}:${d.status}`)).toEqual(["proposal:accepted", "contract:signed", "invoice:paid"]);
});
