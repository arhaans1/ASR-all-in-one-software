import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Downloading a doc as a Word file or a PDF (docs/DOCS.md "Import and export"), from the doc's Download menu.
test("Doc export: download as Word and as PDF", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docexport");
  await page.goto(`/s/${sub}/docs`);
  await page.getByRole("button", { name: "New doc" }).first().click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  await page.getByLabel("Title").fill("Calm Kids: offer");
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("Join for ₹699 today.");
  await expect.poll(async () => (await db<{ title: string; text: string }[]>`select title, text from docs where id = ${docId}`)[0]).toEqual({ title: "Calm Kids: offer", text: "Join for ₹699 today." });

  await page.getByRole("button", { name: "Download" }).click();
  const [word] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Word (.docx)" }).click()]);
  expect(word.suggestedFilename()).toBe("Calm Kids offer.docx");
  const wordBytes = await (await word.createReadStream()).toArray();
  expect(Buffer.concat(wordBytes).subarray(0, 2).toString()).toBe("PK");

  const pdf = await page.request.get(`/s/${sub}/docs/${docId}/export?format=pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["content-disposition"]).toContain("filename*=UTF-8''Calm%20Kids%20offer.pdf");
  expect(Buffer.from(await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  expect((await page.request.get(`/s/${sub}/docs/${docId}/export?format=exe`)).status()).toBe(404);
});
