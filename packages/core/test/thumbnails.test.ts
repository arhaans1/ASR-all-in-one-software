import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { isThumbWidth, makeThumbnail, thumbnailSource } from "../src/thumbnails";

const SB = "https://abc.supabase.co";

describe("thumbnails", () => {
  it("only previews public files in the project's own media and branding buckets", () => {
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/media/sub/ads/a.png`)).toBe(`${SB}/storage/v1/object/public/media/sub/ads/a.png`);
    expect(thumbnailSource(`${SB}/`, `${SB}/storage/v1/object/public/branding/logo.png`)).not.toBeNull();
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/library/sub/docs/a.png`)).toBeNull(); // private bucket
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/sign/media/a.png`)).toBeNull();
    expect(thumbnailSource(SB, `https://evil.example/storage/v1/object/public/media/a.png`)).toBeNull();
    expect(thumbnailSource(SB, `${SB}.evil.example/storage/v1/object/public/media/a.png`)).toBeNull();
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/media/../library/a.png`)).toBeNull();
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/media/%2e%2e/library/a.png`)).toBeNull();
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/media/a.png?x=1`)).toBeNull();
    expect(thumbnailSource(SB, `${SB}/storage/v1/object/public/media/`)).toBeNull();
  });

  it("allows only the fixed widths", () => {
    expect([160, 320, 640, 960, 1280, 1920].every(isThumbWidth)).toBe(true);
    expect(isThumbWidth(1000)).toBe(false);
  });

  it("makes a small WebP and never enlarges", async () => {
    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#3366cc" } }).png().toBuffer();
    const t = await makeThumbnail(big, 320);
    const meta = await sharp(t!).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 320, 160]);
    const small = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#fff" } }).png().toBuffer();
    expect((await sharp((await makeThumbnail(small, 640))!).metadata()).width).toBe(100);
    expect(await makeThumbnail(new TextEncoder().encode("not an image"), 320)).toBeNull();
  });
});
