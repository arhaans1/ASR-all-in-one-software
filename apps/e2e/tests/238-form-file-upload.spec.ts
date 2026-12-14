import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FORMS.md "File upload": a visitor attaches a file to a form's File upload question (one-time address from the
// rate-limited upload route, the file straight to Storage: fake-auth's in-memory Storage here), the server checks its
// bytes on submit, and the team downloads it from Submissions through a short-lived signed link.
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

const field = (id: string, kind: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  label,
  placeholder: null,
  required: true,
  options: [],
  customFieldKey: null,
  param: null,
  showIf: null,
  ...extra,
});

test("forms: a File upload question takes a checked file, and the team downloads it", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "FormFiles");
  const fields = [field("email", "email", "Email"), field("cv", "file", "Your CV", { maxMb: 1 })];
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Job application', ${db.json(fields)}, ${db.json({ validateLeads: false })}) returning id`;
  const formId = form!.id as string;

  // The upload route only hands out addresses for allowed files within the question's limit.
  // A visitor address of its own, so the per-IP limit counts only this test's calls.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const start = (body: Record<string, unknown>) => page.request.post(`/api/forms/${formId}/upload`, { data: body, headers: { "x-forwarded-for": ip } });
  for (const name of ["run.exe", "page.html", "logo.svg", "notes.txt"]) {
    const r = await start({ fieldId: "cv", name, size: 100 });
    expect(r.status(), name).toBe(400);
    expect((await r.json()).error).toContain("can't be attached");
  }
  expect((await (await start({ fieldId: "cv", name: "big.pdf", size: 2 * 1024 * 1024 })).json()).error).toContain("over 1 MB");
  expect((await (await start({ fieldId: "email", name: "cv.pdf", size: 100 })).json()).error).toContain("doesn't take files");
  // A good file gets a one-time address and a token; the 11th request in a minute from one visitor is turned away.
  const ok = await start({ fieldId: "cv", name: "cv.pdf", size: 100 });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ contentType: "application/pdf", token: expect.stringMatching(/^ffu1\./) });
  for (let i = 0; i < 3; i++) expect((await start({ fieldId: "cv", name: "cv.pdf", size: 100 })).status()).toBe(200);
  const limited = await start({ fieldId: "cv", name: "cv.pdf", size: 100 });
  expect(limited.status()).toBe(429);

  const visitor = await browser.newPage();
  await visitor.goto(`/f/${formId}`);
  await expect(visitor.getByText("Choose a file")).toBeVisible();
  await expect(visitor.getByText("up to 1 MB")).toBeVisible();
  const picker = visitor.locator('input[type="file"]');

  // Too big for this question: caught before anything is sent.
  await picker.setInputFiles({ name: "Huge.pdf", mimeType: "application/pdf", buffer: Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]) });
  await expect(visitor.getByTestId("form-file-field").getByRole("alert")).toContainText('"Huge.pdf" is over 1 MB');

  // A page saved as .pdf uploads, but the server's byte check refuses it on submit.
  await picker.setInputFiles({ name: "evil.pdf", mimeType: "application/pdf", buffer: Buffer.from("<html><script>alert(1)</script></html>") });
  await expect(visitor.getByTestId("form-file-field").getByText("evil.pdf")).toBeVisible();
  await visitor.getByLabel("Email").fill("asha@gmail.com");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText(/isn't a file we can take/)).toBeVisible();
  expect(await db`select 1 from form_submissions where form_id = ${formId}`).toHaveLength(0);

  // The real CV goes through.
  await visitor.getByRole("button", { name: "Remove evil.pdf" }).click();
  await picker.setInputFiles({ name: "Asha CV.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect(visitor.getByTestId("form-file-field").getByText("Asha CV.pdf")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("Thank you! We'll be in touch soon.")).toBeVisible();

  const [row] = await db`select id, answers from form_submissions where form_id = ${formId}`;
  const answer = (row!.answers as { label: string; value: string; file?: { path: string; name: string; size: number; type: string } }[]).find((a) => a.label === "Your CV")!;
  expect(answer.value).toBe("Asha CV.pdf");
  expect(answer.file).toMatchObject({ name: "Asha CV.pdf", size: PDF.length, type: "application/pdf" });
  expect(answer.file!.path).toMatch(new RegExp(`^${subAccountId}/${formId}/[0-9a-f-]{36}\\.pdf$`));

  // The team: the file's name is a link that downloads it (a one-minute signed link after their own read of the response).
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions`);
  const link = page.getByRole("link", { name: "Asha CV.pdf" });
  await expect(link).toBeVisible();
  const download = await page.request.get((await link.getAttribute("href"))!);
  expect(download.status()).toBe(200);
  expect(Buffer.from(await download.body()).equals(PDF)).toBe(true);
  // A path the response doesn't list isn't served, and visitors (signed out) get nothing.
  const other = await page.request.get(`/s/${subAccountId}/forms/${formId}/submissions/file?submission=${row!.id}&path=${encodeURIComponent(`${subAccountId}/${formId}/00000000-0000-4000-8000-000000000000.pdf`)}`);
  expect(other.status()).toBe(404);
  const signedOut = await visitor.request.get((await link.getAttribute("href"))!, { maxRedirects: 0 });
  expect(signedOut.status()).not.toBe(200);
});

test("forms: a File upload question can take several files, of its chosen types only", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "FormFilesMany");
  const fields = [field("email", "email", "Email"), field("docs", "file", "Reports", { maxFiles: 2, fileTypes: ["pdf"] })];
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Reports', ${db.json(fields)}, ${db.json({ validateLeads: false })}) returning id`;
  const formId = form!.id as string;

  // A visitor address of its own, so the per-IP limit counts only this test's uploads.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const visitor = await browser.newPage({ extraHTTPHeaders: { "x-forwarded-for": ip } });
  await visitor.goto(`/f/${formId}`);
  const box = visitor.getByTestId("form-file-field");
  await expect(box.getByText("Choose files")).toBeVisible();
  await expect(box.getByText("PDF · up to 10 MB each, 2 files at most")).toBeVisible();
  const picker = visitor.locator('input[type="file"]');
  await expect(picker).toHaveAttribute("multiple", "");
  await expect(picker).toHaveAttribute("accept", ".pdf,application/pdf");

  // Three at once is more than it takes.
  const pdf = (name: string) => ({ name, mimeType: "application/pdf", buffer: PDF });
  await picker.setInputFiles([pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
  await expect(box.getByRole("alert")).toContainText("up to 2 files");

  // A Word file isn't one of its types: the upload route turns it away.
  await picker.setInputFiles({ name: "notes.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("PK") });
  await expect(box.getByRole("alert")).toContainText("can't be attached here");

  // Two PDFs, one after the other; then it's full.
  await picker.setInputFiles(pdf("Lab report.pdf"));
  await expect(box.getByText("Lab report.pdf")).toBeVisible();
  await expect(box.getByText("Add another file")).toBeVisible();
  await picker.setInputFiles(pdf("Scan 2.pdf"));
  await expect(box.getByText("Scan 2.pdf")).toBeVisible();
  await expect(box.getByText("Add another file")).toHaveCount(0);

  await visitor.getByLabel("Email").fill("ravi@gmail.com");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("Thank you! We'll be in touch soon.")).toBeVisible();

  const [row] = await db`select id, answers from form_submissions where form_id = ${formId}`;
  const answer = (row!.answers as { label: string; value: string; file?: unknown; files?: { path: string; name: string }[] }[]).find((a) => a.label === "Reports")!;
  expect(answer.value).toBe("Lab report.pdf, Scan 2.pdf");
  expect(answer.file).toBeUndefined();
  expect(answer.files!.map((f) => f.name)).toEqual(["Lab report.pdf", "Scan 2.pdf"]);

  // The team sees a link for each file, and each downloads.
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions`);
  for (const name of ["Lab report.pdf", "Scan 2.pdf"]) {
    const link = page.getByRole("link", { name });
    await expect(link).toBeVisible();
    const download = await page.request.get((await link.getAttribute("href"))!);
    expect(download.status(), name).toBe(200);
    expect(Buffer.from(await download.body()).equals(PDF)).toBe(true);
  }
});
