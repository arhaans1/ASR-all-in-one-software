import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { docImageFolder, docImagePath, prepareDocImage } from "../src";

/** docs/DOCS.md "Images" */
const SUB = "6f1b0d1e-3c0a-4b8e-9a51-1f0b0f0b0f0b";
const DOC = "0b5c1c47-6c8e-4c39-9a51-6f0b0f0b0f0b";

describe("doc images", () => {
  it("stores WebP, upright, at most 2000 px wide, without the camera's metadata", async () => {
    const photo = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#22aa66" } })
      .jpeg()
      .withMetadata({ orientation: 6, exif: { IFD0: { Make: "PhoneCo", Model: "X1" } } })
      .toBuffer();
    const meta = await sharp(await prepareDocImage(photo)).metadata();
    // Orientation 6 means "rotate 90°": the stored image is turned upright (1500 wide, so not made smaller).
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 1500, 3000]);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    const wide = await sharp(await prepareDocImage(await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#22aa66" } }).png().toBuffer())).metadata();
    expect([wide.width, wide.height]).toEqual([2000, 1000]);
  });

  it("keeps small images their size and animated GIFs animated", async () => {
    const small = await prepareDocImage(await sharp({ create: { width: 40, height: 30, channels: 4, background: "#ff000080" } }).png().toBuffer());
    expect((await sharp(small).metadata()).width).toBe(40);
    // Two 20×40 frames.
    const raw = Buffer.alloc(20 * 80 * 3).fill(200, 0, 20 * 40 * 3);
    const gif = await sharp(raw, { raw: { width: 20, height: 80, channels: 3, pageHeight: 40 } }).gif().toBuffer();
    const animated = await sharp(await prepareDocImage(gif), { animated: true }).metadata();
    expect([animated.format, animated.pages]).toEqual(["webp", 2]);
  });

  it("refuses files that aren't images (or are SVG)", async () => {
    await expect(prepareDocImage(Buffer.from("just text"))).rejects.toThrow("isn't an image we can add");
    await expect(prepareDocImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'))).rejects.toThrow("isn't an image we can add");
    await expect(prepareDocImage(Buffer.alloc(10 * 1024 * 1024 + 1))).rejects.toThrow("up to 10 MB");
  });

  it("puts each image in its doc's folder, under a random name", () => {
    const a = docImagePath(SUB, DOC);
    expect(a).toMatch(new RegExp(`^${SUB}/${DOC}/[0-9a-f-]{36}\\.webp$`));
    expect(docImagePath(SUB, DOC)).not.toBe(a);
    expect(docImageFolder(SUB, DOC)).toBe(`${SUB}/${DOC}`);
    expect(() => docImageFolder(SUB, "../other")).toThrow();
    expect(() => docImageFolder("x", DOC)).toThrow();
  });
});
