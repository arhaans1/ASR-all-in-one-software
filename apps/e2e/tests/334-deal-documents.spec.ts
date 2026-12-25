import { expect, test } from "@playwright/test";
import { db, mailText, newWorkspace, sentTo, signUp, unique } from "./helpers";

// docs/DOCUMENTS.md "Deals", "PDF files", "Saved signature and stamp", and who can change Document settings.

async function dealWorkspace(page: Parameters<typeof newWorkspace>[0], label: string) {
  const { agencyId, subAccountId } = await newWorkspace(page, label);
  const [pipeline] = await db`select id from pipelines where sub_account_id = ${subAccountId} limit 1`;
  const [stage] = await db`select id from pipeline_stages where pipeline_id = ${pipeline!.id} order by position limit 1`;
  const email = `${unique("asha")}@client.test`;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Asha', 'Rao', ${email}) returning id`;
  const [deal] = await db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
    values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage!.id}, ${contact!.id}, 'Ads retainer', 50000) returning id`;
  return { agencyId, subAccountId, dealId: deal!.id as string, contactId: contact!.id as string, email };
}

test("a deal's proposals and invoices: started from the deal, listed there, downloaded as a PDF", async ({ page, browser }) => {
  const { subAccountId, dealId, contactId } = await dealWorkspace(page, "DealDocs");
  const dealUrl = `/s/${subAccountId}/opportunities?deal=${dealId}`;
  await page.goto(dealUrl);
  const section = page.locator("[data-deal-documents]");
  await expect(section.getByText("Nothing for this deal yet.")).toBeVisible();
  await section.getByRole("button", { name: "New proposal or document for this deal" }).click();
  const dialog = page.getByRole("dialog", { name: "New document for this deal" });
  await expect(dialog.getByLabel("Title")).toHaveValue("Ads retainer");
  await expect(dialog.getByLabel(/Add the deal's value as a line \(₹50,000/)).toBeChecked();
  await dialog.getByLabel("Type").selectOption("invoice");
  await dialog.getByLabel("Tax").selectOption("non_gst");
  await dialog.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const [doc] = await db`select deal_id, contact_id, total, number from billing_documents where id = ${id}`;
  expect(doc).toMatchObject({ deal_id: dealId, contact_id: contactId, total: 5_000_000 });

  // The team's PDF, drafts too; nobody signed out gets it.
  const href = await page.getByRole("link", { name: "Download PDF" }).getAttribute("href");
  const pdf = await page.request.get(href!);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["content-disposition"]).toContain(`Invoice-${doc!.number}.pdf`);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const visitor = await browser.newPage();
  expect((await visitor.request.get(href!)).headers()["content-type"] ?? "").not.toContain("pdf");

  // The client downloads theirs from their link.
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  await expect.poll(async () => (await db`select status from billing_documents where id = ${id}`)[0]!.status).toBe("sent");
  await page.reload();
  await visitor.goto((await page.getByRole("link", { name: "Open the client's view" }).getAttribute("href"))!);
  const theirs = await visitor.request.get((await visitor.getByRole("link", { name: "Download PDF" }).getAttribute("href"))!);
  expect((await theirs.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // Back on the deal: listed with its status, one click away.
  await page.goto(dealUrl);
  const row = section.getByRole("link", { name: new RegExp(`Invoice ${doc!.number}`) });
  await expect(row).toContainText("Viewed");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/payments/documents/${id}`));
  await expect(page.getByRole("link", { name: "a deal" })).toBeVisible();
});

test("the saved signature and stamp: on contracts, used to countersign, and only admins change Document settings", async ({ page, browser }) => {
  const { agencyId, subAccountId, contactId } = await dealWorkspace(page, "SavedSign");
  const docs = `/s/${subAccountId}/payments/documents`;
  await page.goto(`${docs}/settings`);
  await page.getByLabel(/^Name/).fill("Priya Sharma, Director");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(page.locator('[data-saved-image="signature"]').getByRole("button", { name: "Upload signature" })).toBeVisible();
  await expect(page.locator('[data-saved-image="stamp"]').getByRole("button", { name: "Upload company stamp" })).toBeVisible();
  await db`update billing_settings set signature_image_url = 'https://files.example.com/sign.png', stamp_image_url = 'https://files.example.com/stamp.png' where sub_account_id = ${subAccountId}`;
  // Saving the other settings keeps the images.
  await page.reload();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  expect((await db`select signature_image_url from billing_settings where sub_account_id = ${subAccountId}`)[0]!.signature_image_url).toBe("https://files.example.com/sign.png");

  const add = async (countersign: boolean) =>
    (await db`insert into billing_documents (agency_id, sub_account_id, kind, contact_id, gst_mode, countersign, lines, status, sent_at)
      values (${agencyId}, ${subAccountId}, 'contract', ${contactId}, 'non_gst', ${countersign}, ${db.json([{ name: "Ads", qty: 1, unitPrice: 100000, rate: 0 }])}, 'sent', now()) returning id`)[0]!.id as string;
  // The client sees them on their copy; the team's page is the editor until someone signs.
  const clientView = async (id: string) => {
    await page.goto(`${docs}/${id}`);
    await page.goto((await page.getByRole("link", { name: "Open the client's view" }).getAttribute("href"))!);
  };
  await clientView(await add(false));
  const signatures = page.locator("[data-signatures]");
  await expect(signatures).toContainText("Priya Sharma, Director");
  await expect(signatures.getByAltText("Company stamp")).toHaveCount(1);

  const waiting = await add(true);
  await clientView(waiting);
  await expect(page.getByText("AGR-2").first()).toBeVisible();
  await expect(signatures.locator('[data-signature-block="business"]')).toContainText("Not signed yet");
  await expect(signatures.locator("img")).toHaveCount(0);
  await page.goto(`${docs}/${waiting}`);
  await page.getByRole("button", { name: "Countersign" }).click();
  const cs = page.getByRole("dialog");
  await expect(cs.getByLabel("Use the saved signature and stamp")).toBeChecked();
  await expect(cs.getByLabel("Your full name")).toHaveValue("Priya Sharma, Director");
  await cs.getByRole("button", { name: "Sign", exact: true }).click();
  await expect.poll(async () => (await db`select countersignature from billing_documents where id = ${waiting}`)[0]!.countersignature).toBe("https://files.example.com/sign.png");

  // A sales closer: documents and products, not the settings or the gateways.
  const closer = await browser.newPage();
  const email = `${unique("closer")}@e2e.test`;
  await signUp(closer, "Sales Closer", email);
  const [user] = await db`select id from profiles where email = ${email}`;
  await db`insert into sub_account_members (agency_id, sub_account_id, user_id, role, modules) values (${agencyId}, ${subAccountId}, ${user!.id}, 'user', ${["payments", "opportunities"]})`;
  await db`insert into membership_overrides (membership_id, permission_key, effect) select id, 'payments.manage', 'allow' from memberships where user_id = ${user!.id} and sub_account_id = ${subAccountId}
    on conflict (membership_id, permission_key) do update set effect = 'allow'`;
  await closer.goto(docs);
  await expect(closer.getByRole("button", { name: "New document" }).first()).toBeVisible();
  await expect(closer.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
  await closer.goto(`${docs}/settings`);
  await expect(closer.getByLabel("UPI ID")).toHaveCount(0);
  await expect(closer.getByRole("button", { name: "Save settings" })).toHaveCount(0);
  await closer.goto(`/s/${subAccountId}/payments/gateways`);
  await expect(closer.getByText(/Only admins connect gateways/)).toBeVisible();
  await closer.goto(`/s/${subAccountId}/payments`);
  await expect(closer.getByRole("button", { name: /New product|Add product|Create product/ }).first()).toBeVisible();
});

test("an invoice sent by email has its PDF attached", async ({ page }) => {
  const { agencyId, subAccountId, contactId, email } = await dealWorkspace(page, "PdfMail");
  const [d] = await db`insert into billing_documents (agency_id, sub_account_id, kind, contact_id, gst_mode, lines) values (${agencyId}, ${subAccountId}, 'invoice', ${contactId}, 'non_gst', ${db.json([{ name: "Ads", qty: 1, unitPrice: 100000, rate: 0 }])}) returning id, number`;
  await page.goto(`/s/${subAccountId}/payments/documents/${d!.id}`);
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Send by").selectOption("email");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await db`select status from messages where sub_account_id = ${subAccountId} and channel = 'email' order by created_at desc limit 1`)[0]?.status ?? null).toBe("sent");
  // No storage key here (servers/env.ts), so the file goes with the email but isn't kept with the conversation
  // (packages/core/test/document-branding.test.ts covers that).
  const mail = (await sentTo("ses")).map(mailText).filter((m) => m.includes(email)).at(-1)!;
  expect(mail).toContain("application/pdf");
  expect(mail).toContain(`Invoice-${d!.number}.pdf`);
});

test("a proposal's Markdown, brand colour and signature boxes show on the client's page, also on a phone", async ({ page, browser }) => {
  const { agencyId, subAccountId, contactId } = await dealWorkspace(page, "DocLook");
  await db`insert into brand_kits (agency_id, sub_account_id, colors) values (${agencyId}, ${subAccountId}, ${["#0f766e"]})
    on conflict (sub_account_id) do update set colors = excluded.colors`;
  const body = "## Your goal\n\nMore **patient enquiries** from Pune.\nSecond line.\n\n> [!NOTE]\n> Ad spend is paid to Meta.\n\n### Plan\n\n1. Kick-off\n2. Launch\n\n- 12 creatives\n- Landing page\n\n| Phase | What happens | Weeks |\n| --- | --- | ---: |\n| Setup | Tracking and page | 1 |\n| Launch | First campaigns | 2 |\n\n---\n\n<script>window.hacked = 1</script>";
  const [doc] = await db`insert into billing_documents (agency_id, sub_account_id, kind, contact_id, title, style, gst_mode, lines, body, terms, status, sent_at)
    values (${agencyId}, ${subAccountId}, 'proposal', ${contactId}, 'Patient growth plan', 'classic', 'non_gst', ${db.json([{ name: "Meta ads", description: "Strategy and creative", qty: 1, unitPrice: 4500000, rate: 0 }, { name: "Landing page", qty: 2, unitPrice: 750000, rate: 0 }])}, ${body}, '**50%** to start', 'sent', now()) returning id`;
  await page.goto(`/s/${subAccountId}/payments/documents/${doc!.id}`);
  const link = (await page.getByRole("link", { name: "Open the client's view" }).getAttribute("href"))!;
  const client = await browser.newPage();
  await client.goto(link);
  const view = client.locator("[data-document]");
  const text = view.locator("[data-document-text]").first();
  await expect(view.getByRole("heading", { name: "Proposal", exact: true })).toHaveCSS("background-color", "rgb(15, 118, 110)");
  await expect(text.getByRole("heading", { name: "Your goal" })).toBeVisible();
  await expect(text.locator("strong").first()).toHaveText("patient enquiries");
  await expect(text.locator("blockquote")).toContainText("Ad spend is paid to Meta.");
  await expect(text.locator("table tbody tr")).toHaveCount(2);
  await expect(text.locator("ol > li")).toHaveCount(2);
  await expect(text).not.toContainText("**");
  await expect(text).not.toContainText("##");
  expect(await client.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
  await expect(view.locator("[data-document-totals]")).toContainText("₹60,000.00");
  await expect(view.locator('[data-signature-block="client"]')).toContainText("Client Acceptance");
  // Nothing wider than a phone's screen.
  await client.setViewportSize({ width: 390, height: 844 });
  expect(await client.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const pdf = await client.request.get(`${link}/pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await client.close();
});
