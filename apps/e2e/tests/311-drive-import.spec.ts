import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { DRIVE_ACCOUNTS, R2_APP_URL } from "../servers/env";
import { createAgency, createClientAccount, db, mock, newWorkspace, signUp } from "./helpers";

const FOLDER = "application/vnd.google-apps.folder";

// docs/DRIVE-IMPORT.md: the app and the real copy worker (services/drive-worker) against a stand-in Google Drive and R2.
test("Import from Google Drive: connect, pick a folder, follow the copy, and run it again without doubles", async ({ page }) => {
  const email = DRIVE_ACCOUNTS[test.info().retry % DRIVE_ACCOUNTS.length]!;
  const video = randomBytes(20 * 1024 * 1024);
  await mock("/__mock/drive", {
    email,
    files: [
      { id: "drive-folder-1", name: "Client course", mimeType: FOLDER, parents: ["root"] },
      { id: "drive-folder-2", name: "Week 1", mimeType: FOLDER, parents: ["drive-folder-1"] },
      { id: "drive-video-1", name: "Lesson 1.mov", mimeType: "video/quicktime", parents: ["drive-folder-2"], data: video.toString("base64") },
      { id: "drive-text-1", name: "notes.txt", mimeType: "text/plain", parents: ["drive-folder-1"], data: Buffer.from("notes").toString("base64") },
      { id: "drive-exe-1", name: "setup.exe", mimeType: "application/x-msdownload", parents: ["drive-folder-1"], data: "TVo=" },
      { id: "drive-form-1", name: "Survey", mimeType: "application/vnd.google-apps.form", parents: ["drive-folder-1"] },
      { id: "drive-shared-1", name: "From the client.pdf", mimeType: "application/pdf", parents: ["elsewhere"], shared: true, data: Buffer.from("%PDF-1.4").toString("base64") },
    ],
  });
  await signUp(page, "Drive Owner", email);
  const agencyId = await createAgency(page, `Drive Agency ${randomBytes(3).toString("hex")}`);
  const subAccountId = await createClientAccount(page, agencyId, "Drive Clinic");

  // Google's consent screen: says yes and goes back with a code.
  await page.route("**/api/google-drive/start?*", async (route) => {
    const url = new URL((await route.fetch({ maxRedirects: 0 })).headers().location!);
    expect(url.hostname).toBe("accounts.google.com");
    expect(url.searchParams.get("scope")).toContain("drive.readonly");
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", url.searchParams.get("state")!);
    back.searchParams.set("code", "e2e-drive-code");
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await page.getByRole("button", { name: /Import from Google Drive/ }).click();
  const dialog = page.getByRole("dialog", { name: "Import from Google Drive" });
  await dialog.getByRole("link", { name: "Connect Google Drive" }).click();
  await expect(dialog.getByText(`Connected as ${email}`)).toBeVisible();
  expect((await db`select refresh_token_encrypted from drive_connections where google_email = ${email}`)[0]!.refresh_token_encrypted).not.toContain("refresh");

  // Files others shared are there too; a file or a whole folder can be picked.
  await dialog.getByRole("tab", { name: "Shared with me" }).click();
  await dialog.getByLabel("Pick From the client.pdf").check();
  await dialog.getByRole("tab", { name: "My Drive" }).click();
  await dialog.getByRole("button", { name: "Client course" }).click();
  await expect(dialog.getByLabel("Pick setup.exe")).toBeDisabled();
  await dialog.getByRole("navigation", { name: "Drive folder" }).getByRole("button", { name: "My Drive" }).click();
  await dialog.getByLabel("Pick Client course").check();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();

  const row = dialog.getByTestId("drive-import").first();
  await expect(row).toHaveAttribute("data-status", "done", { timeout: 45_000 });
  await expect(row).toContainText("3 copied · 2 skipped");
  await row.getByRole("button", { name: "See why" }).click();
  await expect(row).toContainText("Programs and installers");
  await expect(row).toContainText("Google Forms can't be saved as a file");
  const files = async () => (await db`select a.name, f.name as folder, a.size_bytes::int as size, a.storage from media_assets a left join media_folders f on f.id = a.folder_id where a.sub_account_id = ${subAccountId} order by a.name collate "C"`).map((r) => ({ ...r }));
  const all = [
    { name: "From the client.pdf", folder: null, size: 8, storage: "r2" },
    { name: "Lesson 1.mov", folder: "Week 1", size: video.length, storage: "r2" },
    { name: "notes.txt", folder: "Client course", size: 5, storage: "r2" },
  ];
  expect(await files()).toEqual(all);

  // Again: everything is there already.
  await dialog.getByRole("button", { name: "New import" }).click();
  await dialog.getByLabel("Pick Client course").check();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByTestId("drive-import")).toHaveCount(2);
  await expect(dialog.getByTestId("drive-import").first()).toHaveAttribute("data-status", "done", { timeout: 45_000 });
  await expect(dialog.getByTestId("drive-import").first()).toContainText("0 copied · 4 skipped");
  expect(await files()).toEqual(all);
});

test("only the internal team sees the Google Drive import", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "NoDrive");
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await expect(page.getByRole("button", { name: "Upload", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Google Drive/ })).toHaveCount(0);
  expect((await page.request.get(`${R2_APP_URL}/api/google-drive/start?sub=${subAccountId}`, { maxRedirects: 0 })).status()).toBe(403);
});
