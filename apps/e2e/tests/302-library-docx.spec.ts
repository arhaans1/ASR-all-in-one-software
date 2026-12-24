import { expect, test } from "@playwright/test";
import { docx, image, para, run } from "../../../packages/core/test/docx-fixture";
import { db, newWorkspace } from "./helpers";

// Word files in the Library (docs/ONBOARDING-REVAMP.md §4 "Word files"): the preview shows the .docx formatted
// (headings, bold, tables, links, images) instead of "Download it to view"; "Open in Docs" in the preview, the
// right-click menu and the ⋮ menu makes an editable doc of it in the same folder and opens it; other files don't
// offer it; a damaged file says so and still downloads.
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** A 1×1 PNG. */
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("Library: a .docx previews formatted and opens in Docs from the preview and the right-click menu", async ({ page }) => {
  test.setTimeout(150_000);
  const { subAccountId: sub } = await newWorkspace(page, "LibDocx");
  const file = await docx({
    png,
    body: [
      para(run("Welcome pack"), "Heading1"),
      para(`${run("Read ")}${run("this", "<w:b/>")}${run(" first, then ")}<w:hyperlink r:id="rIdL">${run("see the offer")}</w:hyperlink>`),
      `<w:tbl><w:tr><w:tc>${para(run("Week 1"))}</w:tc><w:tc>${para(run("Foundations"))}</w:tc></w:tr></w:tbl>`,
      para(image("rIdI")),
    ].join(""),
  });
  // A .docx whose text can't be read (its ZIP is fine, so the Library takes it).
  const damaged = await docx({ body: "<w:p><w:r><w:t>broken" });

  await page.goto(`/s/${sub}/media`);
  const tabs = page.getByRole("navigation", { name: "Library folders" });
  await tabs.getByRole("button", { name: "New top-level folder" }).click();
  await page.getByLabel("Folder name").fill("Contracts");
  await page.getByRole("button", { name: "Create" }).click();
  await tabs.getByRole("link", { name: "Contracts" }).click();
  const [folder] = await db<{ id: string }[]>`select id from media_folders where sub_account_id = ${sub} and name = 'Contracts'`;
  await expect(page).toHaveURL(new RegExp(`f=${folder!.id}$`));
  await page.getByLabel("Files to upload").setInputFiles([
    { name: "Welcome pack.docx", mimeType: DOCX, buffer: file },
    { name: "Broken.docx", mimeType: DOCX, buffer: damaged },
    { name: "photo.png", mimeType: "image/png", buffer: png },
  ]);
  await expect(page.getByText("3 files uploaded")).toBeVisible();
  const files = page.getByRole("region", { name: "Files" });

  // The preview: the file formatted, links opening in a new tab; nothing about downloading to view it.
  await files.getByRole("button", { name: "Preview Welcome pack.docx" }).click();
  const dialog = page.getByRole("dialog", { name: "Welcome pack.docx" });
  const preview = dialog.getByTestId("docx-preview");
  await expect(preview.locator("h1")).toHaveText("Welcome pack");
  await expect(preview.locator("strong")).toHaveText("this");
  await expect(preview.locator("table td")).toHaveText(["Week 1", "Foundations"]);
  await expect(preview.getByRole("link", { name: "see the offer" })).toHaveAttribute("href", "https://example.com/offer");
  await expect(preview.locator("img")).toHaveAttribute("src", /^data:image\/webp;base64,/);
  await expect(preview.locator("script")).toHaveCount(0);
  await expect(dialog.getByText("Download it to view")).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Download" })).toBeVisible();

  // "Open in Docs" beside Download: a new doc in the same folder, opened at once, with the file kept for download.
  await dialog.getByRole("button", { name: "Open in Docs" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const first = page.url().split("/").pop()!;
  await expect(page.getByLabel("Title")).toHaveValue("Welcome pack");
  const body = page.locator(".ProseMirror");
  await expect(body.locator("h1")).toHaveText("Welcome pack");
  await expect(body.locator("table")).toContainText("Foundations");
  const [made] = await db<{ folder_id: string | null; source: string; original_name: string | null }[]>`select folder_id, source, original_name from docs where id = ${first}`;
  expect(made).toEqual({ folder_id: folder!.id, source: "docx", original_name: "Welcome pack.docx" });

  // Back in the folder, right-click the Word file: "Open in Docs" after Preview.
  await page.goto(`/s/${sub}/media?f=${folder!.id}`);
  const menu = page.getByTestId("context-menu");
  const card = files.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Preview Welcome pack.docx" }) });
  await card.click({ button: "right", position: { x: 30, y: 30 } });
  await expect(menu.getByRole("menuitem")).toHaveText(["Preview", "Open in Docs", "Download", "Public link", "Rename", "Move", "Replace with a new version", "Delete"]);
  await menu.getByRole("menuitem", { name: "Open in Docs" }).click();
  await page.waitForURL((url) => /\/docs\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(first));
  const second = page.url().split("/").pop()!;
  await expect(page.locator(".ProseMirror").locator("h1")).toHaveText("Welcome pack");
  expect((await db<{ folder_id: string | null }[]>`select folder_id from docs where id = ${second}`)[0]!.folder_id).toBe(folder!.id);

  // The ⋮ menu has it too; other files don't.
  await page.goto(`/s/${sub}/media?f=${folder!.id}`);
  await files.getByRole("button", { name: "Actions for Welcome pack.docx" }).click();
  await expect(page.getByRole("menuitem", { name: "Open in Docs" })).toBeVisible();
  await page.keyboard.press("Escape");
  await files.getByRole("button", { name: "Actions for photo.png" }).click();
  await expect(page.getByRole("menuitem", { name: "Preview" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Open in Docs" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A damaged file: a clear message, and Download still there.
  await files.getByRole("button", { name: "Preview Broken.docx" }).click();
  const broken = page.getByRole("dialog", { name: "Broken.docx" });
  await expect(broken.getByRole("alert")).toHaveText("This Word file couldn't be shown here. It may be damaged. Download it to open it in Word.");
  await expect(broken.getByRole("link", { name: "Download" })).toBeVisible();
});
