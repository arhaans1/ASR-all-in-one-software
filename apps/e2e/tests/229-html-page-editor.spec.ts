import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

const HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Glow Clinic</title></head>
<body>
<h1>Clear skin in 30 days</h1>
<p class="intro">Free skin check every Saturday.</p>
<form data-asr-form="auto" data-asr-form-name="Skin check">
  <input name="first_name" placeholder="First name" required>
  <input name="email" type="email" placeholder="Email" required>
  <button type="submit">Book my skin check</button>
  <div data-asr-success hidden>Thanks, see you Saturday!</div>
</form>
</body></html>`;

// docs/CUSTOM-PAGES.md: a custom HTML page made in the app, its form made from the HTML on save, typing over text in the
// preview (with undo), "Find in code", publishing, and restoring an earlier version.
test("HTML page editor: auto form, edit text in the preview, find in code, publish, version history", async ({ page }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "HtmlEditor");

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New HTML page" }).click();
  const dialog = page.getByRole("dialog", { name: "New HTML page" });
  await dialog.getByLabel("Page name").fill("Glow Clinic");
  await dialog.getByLabel("Web address (optional)").fill("glow");
  await dialog.getByLabel("HTML").fill(HTML);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/pages/[0-9a-f-]{36}$`));
  const pageId = page.url().split("/").at(-1)!;

  // Creating the page made the form from its inputs and wrote its id into the code.
  const [form] = await db<{ id: string; name: string }[]>`select id, name from forms where sub_account_id = ${subAccountId}`;
  expect(form?.name).toBe("Skin check");
  const code = page.getByLabel("Page HTML");
  await expect(code).toHaveValue(new RegExp(`data-asr-form="${form!.id}"`));
  const preview = page.frameLocator('iframe[title="Preview"]');
  await expect(preview.getByRole("heading", { name: "Clear skin in 30 days" })).toBeVisible();

  // Edit text: click the heading in the preview, type over it, Enter keeps it; the code follows.
  await page.getByRole("button", { name: "Edit text" }).click();
  const heading = preview.locator("h1");
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "true");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Clear skin in 21 days");
  await page.keyboard.press("Enter");
  await expect(code).toHaveValue(/<h1>Clear skin in 21 days<\/h1>/);
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  // Undo puts the code back.
  await page.getByRole("button", { name: "Undo preview edit" }).click();
  await expect(code).toHaveValue(/<h1>Clear skin in 30 days<\/h1>/);
  // Again, and save it with Ctrl+S.
  await preview.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Clear skin in 21 days");
  await page.keyboard.press("Enter");
  await expect(code).toHaveValue(/<h1>Clear skin in 21 days<\/h1>/);
  await page.getByRole("button", { name: "Edit text" }).click();

  // Find in code: clicking the intro selects it in the code.
  await page.getByRole("button", { name: "Find in code" }).click();
  await preview.locator("p.intro").click();
  await expect
    .poll(() => code.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)))
    .toBe('<p class="intro">Free skin check every Saturday.</p>');
  await page.getByRole("button", { name: "Find in code" }).click();

  await code.press("ControlOrMeta+s");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  const draft = async () => (await db<{ content: { html: string } }[]>`select content from pages where id = ${pageId}`)[0]!.content.html;
  expect(await draft()).toContain("<h1>Clear skin in 21 days</h1>");
  expect((await db`select id from forms where sub_account_id = ${subAccountId}`).length).toBe(1);

  // Publish: the live page shows the saved draft, with the form.
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
  await page.goto(`/p/${subAccountId}/glow`);
  await expect(page.getByRole("heading", { name: "Clear skin in 21 days" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Book my skin check" })).toBeVisible();

  // Version history: the draft before the edit can be restored (into the draft; the live page waits for a publish).
  await page.goto(`/s/${subAccountId}/pages/${pageId}/history`);
  page.once("dialog", (d) => d.accept());
  const restore = page.getByRole("button", { name: /^Restore the version from / });
  await expect(restore.first()).toBeVisible();
  await restore.last().click();
  await expect.poll(draft).toContain("<h1>Clear skin in 30 days</h1>");
  await page.goto(`/p/${subAccountId}/glow`);
  await expect(page.getByRole("heading", { name: "Clear skin in 21 days" })).toBeVisible();
});
