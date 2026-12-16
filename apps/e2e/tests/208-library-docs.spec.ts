import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Docs and sheets in the Library (docs/SHEETS.md "In the Library"): "New file" → Document / Sheet in a folder, the
// editor's way back to that folder, and each item's rename, move, delete (Archived), restore and delete forever.
test("Library: New file makes a doc or sheet in the folder; they open, rename, move, go to Archived and come back", async ({ page }) => {
  test.setTimeout(120_000);
  const { subAccountId: sub } = await newWorkspace(page, "LibraryDocs");
  const tabs = page.getByRole("navigation", { name: "Library folders" });
  const files = page.getByRole("region", { name: "Files" });

  // A top-level folder to work in.
  await page.goto(`/s/${sub}/media`);
  await tabs.getByRole("button", { name: "New top-level folder" }).click();
  await page.getByLabel("Folder name").fill("Copy");
  await page.getByRole("button", { name: "Create" }).click();
  await tabs.getByRole("link", { name: "Copy" }).click();
  const [folder] = await db<{ id: string }[]>`select id from media_folders where sub_account_id = ${sub} and name = 'Copy'`;
  await expect(page).toHaveURL(new RegExp(`f=${folder!.id}`));

  // New file → Document: made in this folder, opened in the editor; its back link returns to the folder.
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("menuitem", { name: "Document", exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  expect((await db`select folder_id, title from docs where id = ${docId}`)[0]).toMatchObject({ folder_id: folder!.id, title: "Untitled document" });
  // The word count follows what's typed (it stayed at "0 words" before).
  await page.getByLabel("Document").click();
  await page.keyboard.type("Hello there big world");
  await expect(page.getByText("4 words", { exact: true })).toBeVisible();
  // Reopened, it counts the saved text (it showed "0 words" until the first change).
  await expect.poll(async () => (await db<{ html: string }[]>`select html from docs where id = ${docId}`)[0]!.html).toContain("Hello there big world");
  await page.reload();
  await expect(page.getByText("4 words", { exact: true })).toBeVisible();
  const back = page.locator(`a[href="/s/${sub}/media?f=${folder!.id}"]`, { hasText: "Library" });
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?f=${folder!.id}$`));
  await expect(files.getByRole("link", { name: "Untitled document", exact: true })).toBeVisible();

  // New file → Sheet.
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("menuitem", { name: "Sheet", exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}$`));
  const sheetId = page.url().split("/").pop()!;
  expect((await db`select folder_id from sheets where id = ${sheetId}`)[0]!.folder_id).toBe(folder!.id);
  await page.goto(`/s/${sub}/media?f=${folder!.id}`);
  await expect(files.getByRole("link", { name: "Untitled sheet", exact: true })).toBeVisible();

  // Rename the doc; open it from the Library.
  await page.getByRole("button", { name: "Actions for Untitled document" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Sales page");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Doc renamed")).toBeVisible();
  await expect(files.getByRole("link", { name: "Sales page", exact: true })).toBeVisible();
  expect((await db`select title from docs where id = ${docId}`)[0]!.title).toBe("Sales page");

  // Move the sheet out of folders: it shows under Unfiled.
  await page.getByRole("button", { name: "Actions for Untitled sheet" }).click();
  await page.getByRole("menuitem", { name: "Move" }).click();
  await page.getByLabel("Move to folder").selectOption("");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("Sheet moved")).toBeVisible();
  await expect(files.getByRole("link", { name: "Untitled sheet", exact: true })).toHaveCount(0);
  await tabs.getByRole("link", { name: "Unfiled (1)" }).click();
  await expect(files.getByRole("link", { name: "Untitled sheet", exact: true })).toBeVisible();

  // Delete the doc: it goes to Archived, comes back with Restore, and can be deleted forever from there.
  await tabs.getByRole("link", { name: "Copy" }).click();
  await page.getByRole("button", { name: "Actions for Sales page" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Doc deleted. Find it under Archived.")).toBeVisible();
  await expect(files.getByRole("link", { name: "Sales page", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Archived", exact: true }).click();
  await page.getByRole("button", { name: "Actions for Sales page" }).click();
  await page.getByRole("menuitem", { name: "Restore" }).click();
  await expect(page.getByText("Doc restored")).toBeVisible();
  expect((await db`select archived_at from docs where id = ${docId}`)[0]!.archived_at).toBeNull();
  // Old Docs and Sheets list links open the folder the docs are in, and the "Docs and sheets" folder once there is one.
  await page.goto(`/s/${sub}/docs`);
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?f=${folder!.id}$`));
  const [landing] = await db<{ id: string }[]>`
    insert into media_folders (agency_id, sub_account_id, name) select agency_id, id, 'Docs and sheets' from sub_accounts where id = ${sub} returning id`;
  await page.goto(`/s/${sub}/sheets`);
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?f=${landing!.id}$`));
  await page.goto(`/s/${sub}/docs/${docId}`);
  await back.click();
  await expect(files.getByRole("link", { name: "Sales page", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Sales page" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Doc deleted. Find it under Archived.")).toBeVisible();
  await page.getByRole("link", { name: "Archived", exact: true }).click();
  await page.getByRole("button", { name: "Actions for Sales page" }).click();
  await page.getByRole("menuitem", { name: "Delete forever" }).click();
  await page.getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByText("Doc deleted forever")).toBeVisible();
  expect(await db`select id from docs where id = ${docId}`).toHaveLength(0);

  // New file → Import a spreadsheet: the imported sheet lands in the open folder.
  await page.goto(`/s/${sub}/media?f=${folder!.id}`);
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("menuitem", { name: "Import a spreadsheet…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Excel or CSV file (.xlsx, .csv)").setInputFiles({ name: "Leads.csv", mimeType: "text/csv", buffer: Buffer.from("Name,City\nAsha,Pune\n") });
  await dialog.getByRole("button", { name: "Import" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}`));
  const imported = page.url().split("/").pop()!.split("?")[0]!;
  expect((await db`select folder_id, title from sheets where id = ${imported}`)[0]).toMatchObject({ folder_id: folder!.id, title: "Leads" });

  // Search finds files in any folder by name, and docs and sheets by their title or text.
  await page.goto(`/s/${sub}/media?q=Asha`);
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results.getByRole("link", { name: "Leads", exact: true })).toBeVisible();
  await expect(results.getByText("1 result")).toBeVisible();
  await results.getByRole("button", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/q=/);
});
