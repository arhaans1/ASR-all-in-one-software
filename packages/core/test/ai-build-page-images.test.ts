import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makePageImage, PAGE_IMAGE_SHAPES } from "../src/ai-builder/page-images";
import type { ImageRequest } from "../src/ai-gen/providers";
import { UserFacingError } from "../src/errors";

// Pictures for pages (docs/AI-BUILDER.md "Images"): the prompt carries the no-text / no-real-people rules, the size
// asked of the provider fits the shape, and the result is cut to the exact shape as WebP.
const square = (
  await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#336699" } })
    .png()
    .toBuffer()
).toString("base64");
const key = { provider: "openai" as const, model: "gpt-image-2.6", apiKey: "sk-test" };

describe("makePageImage", () => {
  it("asks for the shape with the rules and returns a WebP cut to it", async () => {
    const asked: ImageRequest[] = [];
    const out = await makePageImage(
      key,
      { prompt: "  A calm clinic waiting room with plants  ", shape: "wide" },
      async (req) => (asked.push(req), { b64: square, usage: { imageCount: 1, quality: "medium" } }),
    );
    expect(asked[0]).toMatchObject({ provider: "openai", model: "gpt-image-2.6", apiKey: "sk-test", quality: "medium" });
    expect(asked[0]!.prompt).toMatch(/^A calm clinic waiting room with plants\n\n/);
    expect(asked[0]!.prompt).toContain("No text, letters, numbers, watermarks or logos");
    expect(asked[0]!.prompt).toContain("Don't show real or recognisable people");
    const [w, h] = asked[0]!.size!.split("x").map(Number);
    expect(w! / h!).toBeCloseTo(16 / 9, 1);
    const meta = await sharp(out.data).metadata();
    expect([meta.format, meta.width, meta.height, out.width, out.height]).toEqual(["webp", 1600, 900, 1600, 900]);
  });

  it("xAI gets an aspect ratio; every shape comes out at its own size", async () => {
    const asked: ImageRequest[] = [];
    const out = await makePageImage(
      { provider: "xai", model: "grok-imagine-image-2.0", apiKey: "x" },
      { prompt: "Fresh vegetables on a wooden table", shape: "portrait" },
      async (req) => (asked.push(req), { b64: square, usage: { imageCount: 1, quality: "medium" } }),
    );
    expect(asked[0]!.aspectRatio).toBeTruthy();
    expect([out.width, out.height]).toEqual([PAGE_IMAGE_SHAPES.portrait.w, PAGE_IMAGE_SHAPES.portrait.h]);
    expect((await sharp(out.data).metadata()).height).toBe(1600);
  });

  it("refuses a too-short description before calling, and gives the provider's reason when it fails", async () => {
    let called = false;
    await expect(makePageImage(key, { prompt: "hero", shape: "wide" }, async () => ((called = true), { b64: square, usage: { imageCount: 1, quality: "medium" } }))).rejects.toThrow(
      "Describe the picture",
    );
    expect(called).toBe(false);
    const failed = makePageImage(key, { prompt: "A sunny office with a laptop", shape: "square" }, async () => {
      throw new Error("401 Incorrect API key provided");
    });
    await expect(failed).rejects.toBeInstanceOf(UserFacingError);
    await expect(failed).rejects.toThrow("The image couldn't be made: 401 Incorrect API key provided");
  });
});
