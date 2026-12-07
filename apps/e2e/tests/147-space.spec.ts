import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique } from "./helpers";

/** A real (solid colour) PNG, so the app can read its size. */
function png(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7f)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");

// docs/ONBOARDING-REVAMP.md §4: Space, the account's files Google Drive style on top of the media library.
test("Space: folders inside folders, upload images and PDFs, preview, download, rename, move and delete; the client manages only their own files", async ({ page, browser }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Space");
  await page.goto(`/s/${sub}/dashboard`);
  await page.locator('a[data-tab="space"]').click();
  await page.waitForURL(/dashboard\/space$/);
  const folders = page.getByRole("navigation", { name: "Space folders" });
  await expect(folders.getByRole("link")).toHaveText([/Logo & brand/, /Coach images/, /Testimonials/, /Case studies/, /Image ads/, /LMS banners/, /Product boxes/, /Onboarding responses/, /Full media library/]);
  await expect(folders.getByRole("link", { name: "Logo & brand" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Nothing here yet")).toBeVisible();

  // Upload: wrong types are refused; a logo lands in Logo & brand.
  const files = page.getByLabel("Files to upload");
  await files.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("notes.txt: Use an image (PNG, JPEG, WebP, GIF), a PDF, or an MP4 / MOV video.")).toBeVisible();
  await files.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png(80, 40) });
  await expect(page.getByText("File uploaded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview logo.png" })).toBeVisible();

  // A folder, and a PDF inside it.
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("2026 shoot");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.getByRole("link", { name: /2026 shoot/ }).click();
  await page.waitForURL(/in=[0-9a-f-]{36}/);
  await expect(page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "2026 shoot" })).toHaveAttribute("aria-current", "page");
  await page.getByLabel("Files to upload").setInputFiles({ name: "guide.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect(page.getByRole("button", { name: "Preview guide.pdf" })).toBeVisible();
  const [pdf] = await db<{ folder: string; folder_id: string | null; mime: string }[]>`select folder, folder_id, mime from media_assets where sub_account_id = ${sub} and name = 'guide.pdf'`;
  expect(pdf).toMatchObject({ folder: "brand", mime: "application/pdf" });
  expect(pdf!.folder_id).not.toBeNull();

  // Preview and download.
  await page.getByRole("button", { name: "Preview guide.pdf" }).click();
  const preview = page.getByRole("dialog");
  await expect(preview.locator('iframe[title="guide.pdf"]')).toBeVisible();
  await expect(preview.getByRole("link", { name: "Download" })).toHaveAttribute("href", /\?download=guide\.pdf$/);
  await page.keyboard.press("Escape");

  // Rename, then move to Case studies.
  await page.getByRole("button", { name: "Actions for guide.pdf" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("File name").fill("Brand guide.pdf");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Preview Brand guide.pdf" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Brand guide.pdf" }).click();
  await page.getByRole("menuitem", { name: "Move" }).click();
  await page.getByRole("dialog").getByLabel("Space folder").selectOption("case_studies");
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved to Case studies")).toBeVisible();
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  const [moved] = await db<{ folder: string; folder_id: string | null }[]>`select folder, folder_id from media_assets where sub_account_id = ${sub} and name = 'Brand guide.pdf'`;
  expect(moved).toEqual({ folder: "case_studies", folder_id: null });

  // The folder is empty now; delete it.
  await page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Logo & brand" }).click();
  await expect(page.getByRole("link", { name: /2026 shoot/ })).toContainText("0 files");
  await page.getByRole("button", { name: "Actions for folder 2026 shoot" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(page.getByText("Folder removed.")).toBeVisible();
  await expect(page.getByRole("link", { name: /2026 shoot/ })).toHaveCount(0);

  // The client (Client onboarding only) sees the same folders and the team's files, but manages only their own.
  const email = `${unique("space")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByRole("checkbox", { name: "Client onboarding", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Kavya Rao", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  await client.goto(`/s/${sub}/dashboard/space`);
  const cf = client.getByRole("navigation", { name: "Space folders" });
  await expect(cf.getByRole("link", { name: "Full media library" })).toHaveCount(0);
  await client.getByRole("button", { name: "Actions for logo.png" }).click();
  await expect(client.getByRole("menuitem", { name: "Download" })).toBeVisible();
  await expect(client.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await client.keyboard.press("Escape");

  await cf.getByRole("link", { name: "Coach images" }).click();
  await client.waitForURL(/folder=coach_images/);
  await client.getByLabel("Files to upload").setInputFiles([
    { name: "me-1.png", mimeType: "image/png", buffer: png(40, 40) },
    { name: "me-2.png", mimeType: "image/png", buffer: png(40, 40) },
  ]);
  await expect(client.getByText("2 files uploaded")).toBeVisible();
  await client.getByRole("button", { name: "Actions for me-1.png" }).click();
  await client.getByRole("menuitem", { name: "Delete" }).click();
  await expect(client.getByText("File deleted")).toBeVisible();
  await expect(client.getByRole("button", { name: "Preview me-1.png" })).toHaveCount(0);
  await expect(client.getByRole("button", { name: "Preview me-2.png" })).toBeVisible();

  // Their onboarding answers are in Space too.
  await cf.getByRole("link", { name: "Onboarding responses" }).click();
  await expect(client.getByText("The answers from the onboarding form")).toBeVisible();
  await ctx.close();

  // The team sees the client's photo in the media library.
  await page.goto(`/s/${sub}/media?folder=coach_images`);
  await expect(page.getByRole("img", { name: "me-2.png" })).toBeVisible();
});
