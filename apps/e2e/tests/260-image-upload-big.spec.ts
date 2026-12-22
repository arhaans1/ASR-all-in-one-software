import { crc32, deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Live test: Settings → Details → Cover image → Upload with a big PNG crashed the page ("Something went wrong") and
// saved nothing. The host refuses request bodies over about 4.5 MB before the app sees them, and the failed call
// wasn't caught. Image fields' Upload now shrinks big photos in the browser first (lib/upload-image.ts) and shows a
// message when an upload fails.

/** A plain-colour PNG stored without compression, so it's as big as its pixels (here about 4.8 MB). */
function rawPng(width: number, height: number, rgb: [number, number, number]): Buffer {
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
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)), { level: 0 });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

test("a big cover image uploads (made smaller first), and a failed upload shows a message instead of crashing", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BigCover");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Cover circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  const cover = page.getByLabel(/^Cover image/);
  await expect(cover).toBeVisible();

  // Like the host: request bodies over 4.5 MB are refused before the app runs.
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && (req.postDataBuffer()?.length ?? 0) > 4.5 * 1024 * 1024) return route.fulfill({ status: 413, contentType: "text/plain", body: "Request Entity Too Large" });
    return route.fallback();
  });

  const big = rawPng(1600, 1000, [30, 90, 160]);
  expect(big.length).toBeGreaterThan(4.5 * 1024 * 1024);
  await page.getByLabel("Upload an image").first().setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: big });
  await expect(page.getByText("Image uploaded. It's in your Library too.")).toBeVisible();
  await expect(cover).toHaveValue(/\/media\/[0-9a-f-]{36}\/lms_banners\/[0-9a-f-]{36}\.(webp|jpg)$/);
  const [asset] = await db`select mime, size_bytes, width, height from media_assets where sub_account_id = ${subAccountId} and name like 'cover.%'`;
  expect(["image/webp", "image/jpeg"]).toContain(asset!.mime);
  expect(Number(asset!.size_bytes)).toBeLessThan(4 * 1024 * 1024);
  expect([asset!.width, asset!.height]).toEqual([1600, 1000]);
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByText(/Something went wrong/)).toHaveCount(0);

  // A refused or dropped upload request: a message, and the page stays.
  await page.unroute("**/*");
  await page.route("**/*", (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.fallback()));
  await page.getByLabel("Upload an image").first().setInputFiles({ name: "small.png", mimeType: "image/png", buffer: rawPng(40, 20, [200, 40, 40]) });
  await expect(page.getByText("The image didn't upload. Check your connection and try again.")).toBeVisible();
  await expect(page.getByText(/Something went wrong/)).toHaveCount(0);
  await expect(cover).toBeVisible();
});
