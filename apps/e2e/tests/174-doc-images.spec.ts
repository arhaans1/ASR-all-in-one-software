import { expect, test } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { docx, image, para, run } from "../../../packages/core/test/docx-fixture";
import { db, newWorkspace } from "./helpers";

// Images in docs (docs/DOCS.md "Images"): uploaded from the toolbar or pasted, stored as WebP in the doc's folder of the
// doc-images bucket (not inside the doc), shown by their link; "Delete forever" removes them. A Word file's images
// go there too.

/** A plain-colour PNG (no image library in this package). */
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
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
test("Doc images: upload and paste go to Storage as WebP; deleting the doc for good removes them", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docimages");
  await page.goto(`/s/${sub}/docs`);
  await page.getByRole("button", { name: "New doc" }).first().click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  const body = page.locator(".ProseMirror");
  await body.click();
  await page.keyboard.type("Banner below.");

  // Toolbar: Image → Upload.
  await page.getByRole("button", { name: "Image", exact: true }).click();
  await page.getByLabel("Image file").setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: png(2400, 300, [34, 170, 102]) });
  const stored = new RegExp(`/storage/v1/object/public/doc-images/${sub}/${docId}/[0-9a-f-]{36}\\.webp$`);
  await expect(body.locator("img")).toHaveCount(1);
  await expect(body.locator("img").first()).toHaveAttribute("src", stored);
  await expect(body.locator("img").first()).toHaveAttribute("alt", "banner");

  // Pasting an image file (a screenshot) does the same.
  const shot = png(300, 200, [34, 85, 204]);
  await body.locator("p").first().click();
  await page.keyboard.press("End");
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "screenshot.png", { type: "image/png" }));
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, shot.toString("base64"));
  await expect(body.locator("img")).toHaveCount(2);

  // Saved with links, not the image data; each link serves the WebP.
  await expect.poll(async () => ((await db<{ html: string }[]>`select html from docs where id = ${docId}`)[0]!.html.match(/doc-images\//g) ?? []).length).toBe(2);
  const html = (await db<{ html: string }[]>`select html from docs where id = ${docId}`)[0]!.html;
  expect(html).not.toContain("data:image");
  const links = await body.locator("img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src));
  for (const link of links) {
    const res = await page.request.get(link);
    expect(res.headers()["content-type"]).toBe("image/webp");
    const file = Buffer.from(await res.body());
    expect([file.subarray(0, 4).toString(), file.subarray(8, 12).toString()]).toEqual(["RIFF", "WEBP"]);
  }

  // Not an image: refused with a message, nothing added.
  await page.getByRole("button", { name: "Image", exact: true }).click();
  await page.getByLabel("Image file").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("just text") });
  await expect(page.getByText("That file isn't an image we can add (PNG, JPEG, GIF or WebP).")).toBeVisible();
  await expect(body.locator("img")).toHaveCount(2);

  // Deleted for good: its images go too.
  await page.getByRole("button", { name: "Move to bin" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Move to bin" }).click();
  await expect.poll(async () => (await db<{ archived_at: Date | null }[]>`select archived_at from docs where id = ${docId}`)[0]!.archived_at).not.toBeNull();
  await page.goto(`/s/${sub}/docs?bin=1`);
  await page.getByRole("button", { name: "Delete forever" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByText("The bin is empty")).toBeVisible();
  for (const link of links) expect((await page.request.get(link)).status()).toBe(404);
});

test("Doc images: a Word file's images are stored in the new doc's folder, not inside the doc", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docwordimg");
  const file = await docx({ body: para(run("Our logo:")) + para(image("rIdI")), png: png(600, 200, [200, 40, 40]) });
  await page.goto(`/s/${sub}/docs`);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import a document" });
  await dialog.getByLabel("Word file (.docx)").setInputFiles({ name: "Logo.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: file });
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  const img = page.locator(".ProseMirror img");
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute("src", new RegExp(`/storage/v1/object/public/doc-images/${sub}/${docId}/[0-9a-f-]{36}\\.webp$`));
  const html = (await db<{ html: string }[]>`select html from docs where id = ${docId}`)[0]!.html;
  expect(html).not.toContain("data:image");
  const res = await page.request.get((await img.getAttribute("src"))!);
  expect([res.status(), res.headers()["content-type"]]).toEqual([200, "image/webp"]);
});
