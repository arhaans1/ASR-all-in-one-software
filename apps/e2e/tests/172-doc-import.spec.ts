import { expect, test } from "@playwright/test";
import { comment, docx, para, run } from "../../../packages/core/test/docx-fixture";
import { db, newWorkspace } from "./helpers";

// Importing a Word file (docs/DOCS.md "Import and export"): it becomes an editable doc with its formatting and its
// comments (on the same text, with replies, resolved ones resolved); the original downloads from the doc; files that
// aren't Word documents are refused; deleting the doc for good removes the file.
test("Doc import: a Word file becomes an editable doc with its comments; the original downloads", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docimport");
  const file = await docx({
    body: [
      para(run("Calm Kids"), "Heading1"),
      para(`${run("Join for ")}<w:commentRangeStart w:id="1"/>${run("₹699", "<w:b/>")}<w:commentRangeEnd w:id="1"/>${run(" today.")}`),
      para(`<w:commentRangeStart w:id="3"/>${run("Seats are limited.")}<w:commentRangeEnd w:id="3"/>`),
    ].join(""),
    comments: comment("1", "Asha Rao", "Is this the launch price?", "P1") + comment("2", "Ravi", "Yes, for a week.", "P2") + comment("3", "Ravi", "Remove this line", "P3"),
    commentsExtended: '<w15:commentEx w15:paraId="P1"/><w15:commentEx w15:paraId="P2" w15:paraIdParent="P1"/><w15:commentEx w15:paraId="P3" w15:done="1"/>',
  });

  await page.goto(`/s/${sub}/docs`);
  // Not a Word file: refused, nothing created.
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import a document" });
  await dialog.getByLabel("Word file (.docx)").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("just text") });
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByText("That file isn't a Word document (.docx).")).toBeVisible();

  await dialog.getByLabel("Word file (.docx)").setInputFiles({ name: "Calm Kids offer.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: file });
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  await expect(page.getByLabel("Title")).toHaveValue("Calm Kids offer");
  const body = page.locator(".ProseMirror");
  await expect(body.locator("h1")).toHaveText("Calm Kids");
  await expect(body.locator("strong")).toHaveText("₹699");

  // The comments: the open one on "₹699" (highlighted, with its reply); the resolved one under Resolved.
  const [open, done] = await db<{ id: string; body: string }[]>`select id, body from doc_comments where doc_id = ${docId} and parent_id is null order by created_at`;
  expect([open!.body, done!.body]).toEqual(["Asha Rao (Word): Is this the launch price?", "Ravi (Word): Remove this line"]);
  await expect(body.locator(`span[data-comment="${open!.id}"]`)).toHaveText("₹699");
  const panel = page.getByRole("complementary", { name: "Comments" });
  const thread = panel.getByTestId("comment-thread");
  await expect(thread).toHaveCount(1);
  await expect(thread).toContainText("Asha Rao (Word): Is this the launch price?");
  await expect(thread).toContainText("Ravi (Word): Yes, for a week.");
  await panel.getByRole("tab", { name: "Resolved (1)" }).click();
  await expect(panel.getByTestId("comment-thread")).toContainText("Ravi (Word): Remove this line");

  // The doc is editable like any other.
  await body.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Book now.");
  await expect.poll(async () => (await db<{ text: string }[]>`select text from docs where id = ${docId}`)[0]!.text).toContain("Seats are limited. Book now.");

  // The original Word file downloads from the doc.
  await expect(page.getByRole("link", { name: /Original Word file/ })).toBeVisible();
  const signed = (await page.request.get(`/s/${sub}/docs/${docId}/original`, { maxRedirects: 0 })).headers()["location"]!;
  const original = await page.request.get(signed);
  expect(original.status()).toBe(200);
  expect(Buffer.from(await original.body()).equals(file)).toBe(true);

  // Deleted for good: the doc and its file are gone.
  await page.getByRole("button", { name: "Move to bin" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Move to bin" }).click();
  await expect.poll(async () => (await db<{ archived_at: Date | null }[]>`select archived_at from docs where id = ${docId}`)[0]!.archived_at).not.toBeNull();
  await page.goto(`/s/${sub}/docs?bin=1`);
  await page.getByRole("button", { name: "Delete forever" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByText("The bin is empty")).toBeVisible();
  expect((await page.request.get(`/s/${sub}/docs/${docId}/original`)).status()).toBe(404);
  expect((await page.request.get(signed)).status()).toBe(404);
});
