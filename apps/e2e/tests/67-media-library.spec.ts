import { deflateSync } from "node:zlib";
import { expect, test, type Locator } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/** A real (solid colour) PNG of the given size, so the app can read its dimensions. */
function png(width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7f)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const loaded = (img: Locator) => expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

test("Media library: upload images (bad files refused), rename, tag, move to a folder, archive and bring back; the agency logo uploads and is removed", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Media");
  await page.goto(`/s/${subAccountId}/media`);
  await expect(page.getByText("No images here yet")).toBeVisible();
  const files = page.getByLabel("Files to upload");

  // Files that aren't images are refused with a reason.
  await files.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("notes.txt: Use a PNG, JPEG, WebP or GIF image.")).toBeVisible();
  await files.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not really a png") });
  await expect(page.getByText("broken.png: That file isn't a readable image.")).toBeVisible();

  // A real image: stored, listed with its size, and shown from storage.
  await files.setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: png(120, 60) });
  const img = page.getByRole("img", { name: "banner.png" });
  await expect(img).toBeVisible();
  await loaded(img);
  await expect(page.getByText("120×60")).toBeVisible();
  const [row] = await db`select id, path, width, height, folder from media_assets where sub_account_id = ${subAccountId}`;
  expect(row).toMatchObject({ width: 120, height: 60, folder: "other" });

  // Rename, tag and move it (each saves when you leave the box).
  const card = page.getByRole("listitem").filter({ has: page.getByLabel("Tags") }).first();
  await card.getByLabel("Name").fill("Diwali banner");
  await card.getByLabel("Tags").click();
  await expect.poll(async () => (await db`select name from media_assets where id = ${row!.id}`)[0]!.name).toBe("Diwali banner");
  await card.getByLabel("Tags").fill("Diwali, Offer");
  await card.getByLabel("Name").click();
  await expect.poll(async () => (await db`select tags from media_assets where id = ${row!.id}`)[0]!.tags).toEqual(["diwali", "offer"]);
  const folder = card.getByLabel("Folder");
  const target = await folder.locator("option").nth(1).getAttribute("value");
  await folder.selectOption(target!);
  await expect.poll(async () => (await db`select folder from media_assets where id = ${row!.id}`)[0]!.folder).toBe(target);

  // Archive it (the button says which image), find it under Archived, bring it back.
  const archived = page.getByRole("button", { name: "Archive Diwali banner" });
  await archived.click();
  await expect(page.getByRole("img", { name: "Diwali banner" })).toHaveCount(0);
  await page.getByRole("link", { name: "Archived" }).click();
  await page.getByRole("button", { name: "Bring back Diwali banner" }).click();
  await expect(page.getByRole("img", { name: "Diwali banner" })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to the library" }).click();
  await expect(page.getByRole("img", { name: "Diwali banner" })).toBeVisible();

  // The agency's logo: a bad file is refused; a PNG uploads, shows, and can be removed.
  await page.goto(`/agency/${agencyId}/settings`);
  const logoForm = page.locator("form").filter({ has: page.getByLabel("Logo file") });
  await page.getByLabel("Logo file").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("nope") });
  await logoForm.getByRole("button", { name: /Upload/ }).click();
  await expect(page.getByText("That file doesn't look like a valid image.")).toBeVisible();
  await page.getByLabel("Logo file").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png(200, 80) });
  await logoForm.getByRole("button", { name: /Upload/ }).click();
  const logo = page.getByRole("img", { name: /logo$/ }).first();
  await expect(logo).toBeVisible();
  await loaded(logo);
  expect((await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrl).toContain("/storage/v1/object/public/");
  await page.getByRole("button", { name: "Remove logo" }).click();
  await expect.poll(async () => (await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrl ?? null).toBeNull();
});
