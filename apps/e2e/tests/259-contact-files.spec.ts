import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The contact page's Files card (docs/CONTACTS.md "Files"): upload straight to private Storage with the person's own
// session, the row recorded with the size and type Storage reports, open / download through the app's route, remove.
test("contact page: Files card uploads, opens, downloads and removes files", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ContactFiles");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [c] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Asha", last_name: "Rao", email: "asha@example.com" })} returning id`;

  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const card = page.getByTestId("files-card");
  await expect(card.getByText("Drop files here or click to upload")).toBeVisible();

  // Two files at once, plus one the card refuses (a program) before anything is uploaded.
  const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
  const csv = Buffer.from("name,city\nAsha,Pune\n");
  await card.getByTestId("contact-file-input").setInputFiles([
    { name: "Signed contract.pdf", mimeType: "application/pdf", buffer: pdf },
    { name: "leads.csv", mimeType: "text/csv", buffer: csv },
    { name: "setup.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") },
  ]);
  await expect(page.getByText(/Programs and installers \(\.exe\)/)).toBeVisible();
  await expect(page.getByText("2 files added.")).toBeVisible();

  const list = card.getByRole("list", { name: "Files" });
  await expect(list.locator("li[data-file]")).toHaveCount(2);
  // The new files show right away, without the card falling back to its empty state.
  await expect(card.getByText("Drop files here or click to upload")).toHaveCount(0);
  const row = list.locator('li[data-file="Signed contract.pdf"]');
  await expect(row).toContainText(`${pdf.length} B`); // under 1 KB: bytes
  const rows = await db<{ id: string; name: string; size_bytes: number; mime_type: string; path: string; uploaded_by: string | null }[]>`
    select id, name, size_bytes, mime_type, path, uploaded_by from contact_files where contact_id = ${c!.id} order by lower(name)`;
  expect(rows.map((r) => [r.name, Number(r.size_bytes), r.mime_type])).toEqual([
    ["leads.csv", csv.length, "text/csv"],
    ["Signed contract.pdf", pdf.length, "application/pdf"],
  ]);
  expect(rows[1]!.path.startsWith(`${subAccountId}/${c!.id}/`)).toBe(true);
  expect(rows[1]!.uploaded_by).not.toBeNull();

  // The name opens a PDF in a new tab; Download downloads it. Both go through the app's route, which redirects to a
  // short-lived signed link.
  const pdfId = rows[1]!.id;
  await expect(row.getByRole("link", { name: "Signed contract.pdf", exact: true })).toHaveAttribute("href", `/s/${subAccountId}/contacts/${c!.id}/files/${pdfId}`);
  await expect(row.getByRole("link", { name: "Download Signed contract.pdf" })).toHaveAttribute("href", `/s/${subAccountId}/contacts/${c!.id}/files/${pdfId}?download=1`);
  const res = await page.request.get(`/s/${subAccountId}/contacts/${c!.id}/files/${pdfId}`, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers()["location"]).toContain("/object/sign/contact-files/");
  const body = await page.request.get(`/s/${subAccountId}/contacts/${c!.id}/files/${pdfId}?download=1`);
  expect(Buffer.from(await body.body()).equals(pdf)).toBe(true);
  // Another contact's address for the file finds nothing.
  const [other] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Ravi" })} returning id`;
  expect((await page.request.get(`/s/${subAccountId}/contacts/${other!.id}/files/${pdfId}`, { maxRedirects: 0 })).status()).toBe(404);

  // Remove, confirmed.
  page.once("dialog", (d) => void d.accept());
  await list.getByRole("button", { name: "Remove leads.csv" }).click();
  await expect(page.getByText("File removed.")).toBeVisible();
  await expect(list.locator("li[data-file]")).toHaveCount(1);
  expect(await db`select 1 from contact_files where contact_id = ${c!.id} and name = 'leads.csv'`).toHaveLength(0);

  // On a phone the card is under Overview and still usable.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}?tab=overview`);
  const phoneRow = page.getByTestId("files-card").locator('li[data-file="Signed contract.pdf"]');
  await expect(phoneRow).toBeVisible();
  await expect(phoneRow.getByRole("button", { name: "Remove Signed contract.pdf" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
