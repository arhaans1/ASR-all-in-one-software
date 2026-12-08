import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("pages: Undo and Redo in the page editor, by button and keyboard, saved like any edit", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Undo");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Undo page");
  await dialog.getByLabel("Web address").fill("undo-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([
    { id: "t1", type: "text", heading: "First block", body: "One." },
    { id: "t2", type: "text", heading: "Second block", body: "Two." },
  ])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });
  const savedIds = async () => {
    const [row] = await db<{ ids: string[] }[]>`select array(select s->>'id' from jsonb_array_elements(content->'sections') s) as ids from pages where id = ${pageId}`;
    return row!.ids;
  };

  // Delete the second section, then bring it back with Undo; the restored version is saved.
  await section("Second block").hover();
  await section("Second block").getByRole("button", { name: "Delete section" }).click();
  await expect(page.getByText("Second block", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect.poll(savedIds).toEqual(["t1"]);
  await undo.click();
  await expect(page.getByText("Second block", { exact: true })).toBeVisible();
  await expect(redo).toBeEnabled();
  await expect.poll(savedIds).toEqual(["t1", "t2"]);

  // Redo deletes it again; the keyboard undoes and redoes too (focus outside text boxes).
  await redo.click();
  await expect(page.getByText("Second block", { exact: true })).toHaveCount(0);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByText("Second block", { exact: true })).toBeVisible();

  // Moving is a step of its own: two moves, two undos.
  await section("Second block").hover();
  await section("Second block").getByRole("button", { name: "Move up" }).click();
  await expect.poll(savedIds).toEqual(["t2", "t1"]);
  await section("Second block").hover();
  await section("Second block").getByRole("button", { name: "Move down" }).click();
  await undo.click();
  await expect.poll(savedIds).toEqual(["t2", "t1"]);
  await undo.click();
  await expect.poll(savedIds).toEqual(["t1", "t2"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(savedIds).toEqual(["t2", "t1"]);
});

test("pages: Phone preview shows the saved draft in a phone-width frame", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Phone");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Phone page");
  await dialog.getByLabel("Web address").fill("phone-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Small screens", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Phone preview" }).click();
  const preview = page.getByRole("dialog", { name: "Phone preview" });
  const frame = preview.locator("iframe");
  await expect(frame).toBeVisible();
  expect(Math.round((await frame.boundingBox())!.width)).toBeLessThanOrEqual(390);
  await expect(page.frameLocator('iframe[title="Phone preview"]').getByText("Small screens")).toBeVisible();
});
