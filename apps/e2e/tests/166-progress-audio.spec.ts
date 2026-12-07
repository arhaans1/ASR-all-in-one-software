import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Progress bar and audio sections".
test("pages: progress bar and audio sections, set up in the editor and shown on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "ProgressAudio");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Step two");
  await dialog.getByLabel("Web address").fill("step-two");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Nearly done", body: "One more step." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });
  const add = page.getByRole("dialog", { name: "Add a section" });

  await page.getByRole("button", { name: "Add section" }).first().click();
  await add.getByRole("button", { name: "Progress bar", exact: true }).click();
  await section("Progress bar").getByRole("button", { name: "Links, images & items" }).click();
  const bar = page.getByRole("dialog", { name: "Progress bar settings" });
  await bar.getByLabel("Text", { exact: true }).fill("Step 2 of 3");
  await bar.getByLabel("Filled (%)").fill("66");
  await page.keyboard.press("Escape");

  await section("Progress bar").getByRole("button", { name: "Add section" }).click();
  await add.getByRole("button", { name: "Audio", exact: true }).click();
  await expect(section("Audio").getByText("Add the audio file's https link in section settings.")).toBeVisible();

  await eventually(async () => {
    const [row] = await db`select content -> 'sections' as s from pages where id = ${pageId}`;
    const s = row!.s as { type: string; percent?: number; label?: string }[];
    return s.some((x) => x.type === "progress" && x.percent === 66 && x.label === "Step 2 of 3") && s.some((x) => x.type === "audio") ? true : undefined;
  }, "the sections saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/step-two`);
  const progress = visitor.getByRole("progressbar", { name: "Step 2 of 3" });
  await expect(progress).toHaveAttribute("aria-valuenow", "66");
  await expect(visitor.getByText("66%")).toBeVisible();
  // No audio link yet: nothing shown to visitors.
  await expect(visitor.locator("[data-audio-player]")).toHaveCount(0);
  await expect(visitor.getByRole("heading", { name: "Listen" })).toHaveCount(0);

  await section("Audio").getByRole("button", { name: "Links, images & items" }).click();
  await page.getByRole("dialog", { name: "Audio settings" }).getByLabel("Audio file link (https://…)").fill("https://media.example.com/episode-1.mp3");
  await page.keyboard.press("Escape");
  await expect(section("Audio").locator("audio")).toHaveAttribute("src", "https://media.example.com/episode-1.mp3");
  await page.getByRole("button", { name: "Update live page" }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Listen" })).toBeVisible();
  await expect(visitor.locator("[data-audio-player]")).toHaveAttribute("src", "https://media.example.com/episode-1.mp3");
  await visitor.close();
});
