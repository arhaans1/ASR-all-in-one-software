import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Pages that can't be read": a page whose stored content doesn't match (seeded as {}, or a section
// saved before its shape changed) still opens in the editor, says what was left out, and the next change repairs it.
test("pages: the editor opens a page with unreadable content and the next change repairs it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BrokenPage");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Seeded page");
  await dialog.getByLabel("Web address").fill("seeded-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Stored as {}: opens blank, with a notice instead of an error page.
  await db`update pages set content = '{}'::jsonb where id = ${pageId}`;
  await page.reload();
  const notice = page.getByRole("alert").filter({ hasText: "Part of this page couldn't be read." });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("The page's colours and font couldn't be read, so the defaults are used.");

  // A good section next to one whose type no longer exists: the good one shows, the notice names the other.
  await db`update pages set content = ${db.json({
    theme: { primaryColor: "#0f766e", style: "light", font: "sans" },
    seo: { title: "Seeded", description: "" },
    sections: [{ id: "old", type: "retired-section" }, { id: "t1", type: "text", heading: "Our clinic", body: "Hello." }],
  })}::jsonb where id = ${pageId}`;
  await page.reload();
  await expect(notice).toContainText("1 section couldn't be read and was left out.");
  await expect(page.getByText("Our clinic", { exact: true })).toBeVisible();

  // The next change saves the readable version; the notice is gone after that.
  await page.getByRole("button", { name: "Add section" }).first().click();
  await page.getByRole("dialog", { name: "Add a section" }).getByRole("button", { name: "Gallery", exact: true }).click();
  await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const ids = (row!.content.sections as { id: string; type: string }[]).map((s) => s.type);
    return !ids.includes("retired-section") && ids.includes("text") && ids.includes("gallery");
  }, "the repaired page saved");
  await page.reload();
  await expect(notice).toHaveCount(0);

  // Visitors: a live page with a broken section still shows the rest.
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  await db`update pages set published_content = jsonb_set(published_content, '{sections}', ${db.json([{ id: "old", type: "retired-section" }])}::jsonb || (published_content->'sections')) where id = ${pageId}`;
  const visitor = await browser.newPage();
  const res = await visitor.goto(`/p/${subAccountId}/seeded-page`);
  expect(res!.status()).toBe(200);
  await expect(visitor.getByRole("heading", { name: "Our clinic" })).toBeVisible();
  await visitor.close();
});
