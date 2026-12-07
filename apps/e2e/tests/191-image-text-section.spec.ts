import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Image + text section".
test("pages: an Image + text section puts a picture beside the text, on either side", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Image text");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Story");
  await dialog.getByLabel("Web address").fill("story-image-text");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Our story", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Add section" }).first().click();
  await page.getByRole("dialog", { name: "Add a section" }).getByRole("button", { name: "Image + text", exact: true }).click();
  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Image + text", { exact: true }) });
  await expect(section.getByRole("heading", { name: "Why it works" })).toBeVisible();

  await section.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Image + text settings" });
  await sheet.getByLabel("Picture on the").selectOption("right");
  await sheet.getByRole("textbox", { name: "Image link (https://…)" }).fill("https://images.example.com/coach.jpg");
  await sheet.getByRole("textbox", { name: "Image description (for accessibility)" }).fill("The coach at work");
  await sheet.getByRole("button", { name: /add a button/i }).click();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const s = (row!.content.sections as { type: string; imageSide?: string; imageUrl?: string; ctaLabel?: string | null }[]).find((x) => x.type === "imagetext");
    return s?.imageSide === "right" && s.imageUrl && s.ctaLabel ? s : undefined;
  }, "the saved image + text section");
  expect(saved).toMatchObject({ imageSide: "right", imageUrl: "https://images.example.com/coach.jpg", alt: "The coach at work" });

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/story-image-text`);
  const block = visitor.locator('[data-image-side="right"]');
  await expect(block.getByRole("img", { name: "The coach at work" })).toHaveAttribute("src", "https://images.example.com/coach.jpg");
  await expect(block.getByRole("heading", { name: "Why it works" })).toBeVisible();
  // Wide screens: picture on the right of the text. Phones: picture above the text.
  const box = async (name: string) => (await block.getByRole(name === "img" ? "img" : "heading").first().boundingBox())!;
  await visitor.setViewportSize({ width: 1280, height: 900 });
  expect((await box("img")).x).toBeGreaterThan((await box("heading")).x);
  await visitor.setViewportSize({ width: 390, height: 900 });
  expect((await box("img")).y).toBeLessThan((await box("heading")).y);
});
