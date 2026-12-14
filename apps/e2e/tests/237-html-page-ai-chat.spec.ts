import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AI-BUILDER.md "In the page editor": the HTML page editor's "Ask AI" panel. An element picked with Find in code
// goes with the message (its HTML), unsaved code is saved first, the AI's change (servers/mocks.ts: edit_page_html)
// loads in the editor with the panel still open, and "Undo this change" puts the page back.
const HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Glow Clinic</title></head>
<body>
<h1>Clear skin in 30 days</h1>
<p class="intro">Free skin check every Saturday.</p>
</body></html>`;

test("HTML page editor: Ask AI about a picked element, the change loads, and Undo puts it back", async ({ page }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "HtmlAiChat");
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"h".repeat(24)}HTM1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New HTML page" }).click();
  const dialog = page.getByRole("dialog", { name: "New HTML page" });
  await dialog.getByLabel("Page name").fill("Glow Clinic");
  await dialog.getByLabel("Web address (optional)").fill("glow");
  await dialog.getByLabel("HTML").fill(HTML);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/pages/[0-9a-f-]{36}$`));
  const pageId = page.url().split("/").at(-1)!;
  const draft = async () => (await db<{ content: { html: string } }[]>`select content from pages where id = ${pageId}`)[0]!.content.html;
  const code = page.getByLabel("Page HTML");
  const preview = page.frameLocator('iframe[title="Preview"]');
  await expect(preview.getByRole("heading", { name: "Clear skin in 30 days" })).toBeVisible();

  // An unsaved change in the code, then Ask AI about the intro picked with Find in code.
  await code.fill((await code.inputValue()).replace("Clear skin in 30 days", "Clear skin in 21 days"));
  // (A pick counts once the preview shows the code as it is now.)
  await expect(preview.getByRole("heading", { name: "Clear skin in 21 days" })).toBeVisible();
  await page.getByRole("button", { name: "Ask AI" }).click();
  const chat = page.getByRole("region", { name: "AI chat" });
  await expect(chat).toBeVisible();
  await page.getByRole("button", { name: "Find in code" }).click();
  await preview.locator("p.intro").click();
  await expect(chat.getByText("Selected: p")).toBeVisible();
  await chat.getByLabel("Ask AI to change this page").fill("Make this part friendlier.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("Done. That part is friendlier now.")).toBeVisible({ timeout: 60_000 });

  // The code was saved first, the AI changed only the picked part, and the editor shows it with the panel open.
  await expect.poll(draft).toContain(`<p class="intro">Come in, we're glad you're here</p>`);
  expect(await draft()).toContain("<h1>Clear skin in 21 days</h1>");
  await expect(code).toHaveValue(/Come in, we're glad you're here/);
  await expect(preview.getByText("Come in, we're glad you're here")).toBeVisible();
  await expect(chat).toBeVisible();
  const [session] = await db<{ target_kind: string; target_id: string; mode: string }[]>`select target_kind, target_id, mode from ai_build_sessions where sub_account_id = ${subAccountId}`;
  expect(session).toMatchObject({ target_kind: "page", target_id: pageId, mode: "html" });

  // Undo puts the page back to before that message (with the code saved before it).
  page.once("dialog", (d) => void d.accept());
  await chat.getByRole("button", { name: "Undo this change" }).click();
  await expect.poll(draft).toContain(`<p class="intro">Free skin check every Saturday.</p>`);
  expect(await draft()).toContain("<h1>Clear skin in 21 days</h1>");
  await expect(code).toHaveValue(/Free skin check every Saturday\./);
});
