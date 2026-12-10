import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, tick } from "./helpers";

// docs/FUNNELS.md "Image and text section": a picture beside a heading, text, ticked lines and a button.
test("pages: Image and text section: ticked lines, picture side and button, shown on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "SplitSection");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Coaching");
  await dialog.getByLabel("Web address").fill("coaching-split");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Coaching", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  // The AI can write this one too.
  await expect(add.getByRole("combobox", { name: "Section type" }).locator("option", { hasText: "Image and text" })).toHaveCount(1);
  await add.getByRole("button", { name: "Image and text", exact: true }).click();
  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Image and text", { exact: true }) });
  await expect(section.getByText("Add an image link in section settings")).toBeVisible();

  await section.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Image and text settings" });
  await sheet.getByLabel("Picture on the").selectOption("right");
  await sheet.getByLabel("Line 2", { exact: true }).fill("Weekly 1:1 calls");
  await sheet.getByRole("button", { name: "Remove line 3" }).click();
  await sheet.getByRole("button", { name: "+ Add a button" }).click();
  await page.keyboard.press("Escape");

  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const s = (row!.content.sections as { type: string; bullets?: { text: string }[]; ctaLabel?: string | null }[]).find((x) => x.type === "split");
    return s && s.bullets?.length === 2 && s.ctaLabel ? s : undefined;
  }, "the saved section");
  expect(saved).toMatchObject({ imageSide: "right", bullets: [{ text: "First benefit" }, { text: "Weekly 1:1 calls" }], ctaLabel: "Continue" });

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/coaching-split`);
  const live = visitor.locator("[data-split-section]");
  await expect(live.getByRole("heading", { name: "Why it works" })).toBeVisible();
  await expect(live.getByRole("listitem")).toHaveText(["First benefit", "Weekly 1:1 calls"]);
  await expect(live.getByRole("link", { name: "Continue" }).or(live.getByRole("button", { name: "Continue" }))).toBeVisible();
  // No picture yet: the text stands alone.
  await expect(live.locator("img")).toHaveCount(0);

  await db`update pages set published_content = jsonb_set(published_content, '{sections,1,imageUrl}', '"https://images.example.com/coach.jpg"'::jsonb) where id = ${pageId}`;
  // The live page is an edge-cached copy (docs/FUNNELS.md "Speed"): the tick purges it after a change, as within a minute live.
  await tick();
  await visitor.reload();
  const img = live.locator("img");
  await expect(img).toHaveAttribute("src", "https://images.example.com/coach.jpg");
  await expect(img).toHaveClass(/md:order-2/);
  await visitor.close();
});
