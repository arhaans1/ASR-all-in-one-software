import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The Library's right-click menu (docs/ONBOARDING-REVAMP.md §4 "Right-click menu"): on empty space, New folder, Upload
// files, New doc and New sheet in the open folder; on a file or folder card, that item's own menu at the pointer.

type Watched = { lastContextMenu?: { prevented: boolean } };
/** Notes whether each right-click was left to the browser's own menu (the page didn't call preventDefault). */
const watchContextMenus = (page: Page) =>
  page.evaluate(() => window.addEventListener("contextmenu", (e) => setTimeout(() => ((window as Watched).lastContextMenu = { prevented: e.defaultPrevented })), true));
/** Forgets earlier right-clicks, so the next check reads the next one. */
const forget = (page: Page) => page.evaluate(() => void ((window as Watched).lastContextMenu = undefined));
/** Whether the last right-click kept the browser's own menu. */
async function browserMenuKept(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as Watched).lastContextMenu !== undefined)).toBe(true);
  return page.evaluate(() => {
    const kept = !(window as Watched).lastContextMenu!.prevented;
    (window as Watched).lastContextMenu = undefined;
    return kept;
  });
}

/** Right-click the file area's own padding, where there's never a card. */
async function rightClickEmpty(drop: Locator, corner: "start" | "end" = "start") {
  const box = (await drop.boundingBox())!;
  await drop.click({ button: "right", position: { x: corner === "start" ? 6 : box.width - 6, y: box.height - 6 } });
}

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("Library: right-click opens New folder / Upload / New doc / New sheet on empty space, and an item's own menu on its card", async ({ page }) => {
  test.setTimeout(120_000);
  const { subAccountId: sub } = await newWorkspace(page, "LibRightClick");
  const tabs = page.getByRole("navigation", { name: "Library folders" });
  const menu = page.getByTestId("context-menu");
  const drop = page.getByTestId("library-drop");

  await page.goto(`/s/${sub}/media`);
  await tabs.getByRole("button", { name: "New top-level folder" }).click();
  await page.getByLabel("Folder name").fill("Work");
  await page.getByRole("button", { name: "Create" }).click();
  await tabs.getByRole("link", { name: "Work" }).click();
  const [work] = await db<{ id: string }[]>`select id from media_folders where sub_account_id = ${sub} and name = 'Work'`;
  await expect(page).toHaveURL(new RegExp(`f=${work!.id}$`));
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  await watchContextMenus(page);

  // Empty space: our menu, not the browser's, at the pointer.
  const area = (await drop.boundingBox())!;
  await page.mouse.click(area.x + 40, area.y + 40, { button: "right" });
  await expect(menu).toBeVisible();
  expect(await browserMenuKept(page)).toBe(false);
  await expect(menu.getByRole("menuitem")).toHaveText(["New folder", "Upload files", "Upload a folder", "New doc", "New sheet"]);
  const at = (await menu.boundingBox())!;
  expect(Math.abs(at.x - (area.x + 40))).toBeLessThan(4);
  expect(Math.abs(at.y - (area.y + 40))).toBeLessThan(8);
  // Escape closes it.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // From the keyboard: arrow to New folder, Enter; the folder is made in the open folder.
  await page.mouse.click(area.x + 40, area.y + 40, { button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "New folder" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await page.getByLabel("Folder name").fill("Drafts");
  await page.getByRole("button", { name: "Create" }).click();
  const folders = page.getByRole("region", { name: "Folders" });
  await expect(folders.getByRole("link", { name: "Drafts" })).toBeVisible();
  expect((await db`select parent_id from media_folders where sub_account_id = ${sub} and name = 'Drafts'`)[0]!.parent_id).toBe(work!.id);

  // Upload files: the file picker, then the file lands in this folder.
  await rightClickEmpty(drop);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), menu.getByRole("menuitem", { name: "Upload files" }).click()]);
  await chooser.setFiles({ name: "photo.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByText("File uploaded")).toBeVisible();
  const files = page.getByRole("region", { name: "Files" });
  await expect(files.getByRole("button", { name: "Preview photo.png" })).toBeVisible();
  expect((await db`select folder_id from media_assets where sub_account_id = ${sub} and name = 'photo.png'`)[0]!.folder_id).toBe(work!.id);

  // A file card: its own menu (the ⋮ one) at the pointer, and it works.
  const card = files.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Preview photo.png" }) });
  const cardBox = (await card.boundingBox())!;
  await forget(page);
  await page.mouse.click(cardBox.x + 30, cardBox.y + 30, { button: "right" });
  await expect(menu).toBeVisible();
  expect(await browserMenuKept(page)).toBe(false);
  await expect(menu.getByRole("menuitem")).toHaveText(["Preview", "Download", "Copy link", "Rename", "Move", "Delete"]);
  const cardMenu = (await menu.boundingBox())!;
  expect(Math.abs(cardMenu.x - (cardBox.x + 30))).toBeLessThan(4);
  // A click outside closes it.
  await page.getByRole("heading", { name: "Folders" }).click();
  await expect(menu).toHaveCount(0);
  await page.mouse.click(cardBox.x + 30, cardBox.y + 30, { button: "right" });
  await menu.getByRole("menuitem", { name: "Rename" }).click();
  // Text fields keep the browser's own menu (copy, paste), even inside the card's dialog.
  await forget(page);
  await page.getByLabel("File name").click({ button: "right" });
  expect(await browserMenuKept(page)).toBe(true);
  await expect(menu).toHaveCount(0);
  await page.getByLabel("File name").fill("cover.png");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(files.getByRole("button", { name: "Preview cover.png" })).toBeVisible();

  // A folder card: the folder's menu.
  await folders.getByRole("listitem").filter({ hasText: "Drafts" }).click({ button: "right", position: { x: 12, y: 12 } });
  for (const item of ["Rename", "Move", "Delete folder"]) await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Near the window's edge the menu flips and shifts so it stays in view.
  const viewport = page.viewportSize()!;
  await drop.scrollIntoViewIfNeeded();
  const edge = (await drop.boundingBox())!;
  // (10px in from the area's rounded corner.) The menu moves under the pointer here: letting go of the button isn't a choice.
  const x = Math.min(edge.x + edge.width, viewport.width) - 10;
  const y = Math.min(edge.y + edge.height, viewport.height) - 10;
  await page.mouse.click(x, y, { button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "New folder" })).toBeVisible();
  const placed = (await menu.boundingBox())!;
  expect(placed.x).toBeGreaterThanOrEqual(0);
  expect(placed.y).toBeGreaterThanOrEqual(0);
  expect(placed.x + placed.width).toBeLessThanOrEqual(viewport.width);
  expect(placed.y + placed.height).toBeLessThanOrEqual(viewport.height);
  await page.keyboard.press("Escape");

  // The search box keeps the browser's own menu too.
  await forget(page);
  await page.getByRole("searchbox", { name: "Search the Library" }).click({ button: "right" });
  expect(await browserMenuKept(page)).toBe(true);
  await expect(menu).toHaveCount(0);

  // New doc: made in this folder and opened; back in the Library, its card's menu opens on right-click too.
  await rightClickEmpty(drop);
  await menu.getByRole("menuitem", { name: "New doc" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  expect((await db`select folder_id from docs where id = ${docId}`)[0]!.folder_id).toBe(work!.id);
  await page.goto(`/s/${sub}/media?f=${work!.id}`);
  await files.getByRole("link", { name: "Untitled document", exact: true }).click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");

  // New sheet.
  await rightClickEmpty(drop, "end");
  await menu.getByRole("menuitem", { name: "New sheet" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}$`));
  const sheetId = page.url().split("/").pop()!;
  expect((await db`select folder_id from sheets where id = ${sheetId}`)[0]!.folder_id).toBe(work!.id);
});
