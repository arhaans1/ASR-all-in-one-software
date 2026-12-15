import { crc32, deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Live test: Settings → Details → Cover image → Upload. The field had the new file, but the preview under it kept the
// old cover until "Save details" finished (it was drawn from the saved cover). The preview now follows the field:
// an upload, a Library pick or a typed address shows straight away, before saving. Same for the Icon.

/** A small plain-colour PNG. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

test("the cover and icon previews show a new image as soon as it's uploaded or typed, before saving", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CoverPreview");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Preview circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  const cover = page.getByLabel(/^Cover image/);
  const coverPreview = page.getByRole("img", { name: "Current cover image" });
  await expect(cover).toBeVisible();
  await expect(coverPreview).toHaveCount(0);

  // A saved cover (saving needs an https address: in production the Library's addresses are https; here storage is http).
  const oldUrl = "https://cdn.example.com/old-cover.png";
  await db`update communities set cover_image_url = ${oldUrl} where sub_account_id = ${subAccountId} and name = 'Preview circle'`;
  await page.reload();
  await expect(cover).toHaveValue(oldUrl);
  await expect(coverPreview).toHaveAttribute("data-media-preview", oldUrl);

  // A new cover: the preview shows it straight away, without saving.
  await page.getByLabel("Upload an image").first().setInputFiles({ name: "new.png", mimeType: "image/png", buffer: png(160, 90, [200, 40, 40]) });
  await expect(cover).not.toHaveValue(oldUrl);
  const newUrl = await cover.inputValue();
  await expect(coverPreview).toHaveAttribute("data-media-preview", newUrl);
  expect(await coverPreview.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(newUrl);

  // Typing an address, or clearing the box, updates it too.
  await cover.fill("https://example.com/typed.png");
  await expect(coverPreview).toHaveAttribute("data-media-preview", "https://example.com/typed.png");
  await cover.fill("");
  await expect(coverPreview).toHaveCount(0);

  // The icon works the same way.
  const icon = page.getByLabel(/^Icon/);
  const iconPreview = page.getByRole("img", { name: "Current icon" });
  await expect(iconPreview).toHaveCount(0);
  await page.getByLabel("Upload an image").nth(1).setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: png(64, 64, [40, 160, 80]) });
  await expect(icon).toHaveValue(/\/lms_banners\//);
  await expect(iconPreview).toHaveAttribute("data-media-preview", await icon.inputValue());
});
