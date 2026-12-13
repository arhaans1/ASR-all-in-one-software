import { describe, expect, it } from "vitest";
import { isVimeoLink, vimeoThumbnail, youtubeThumbnail } from "../src/course-video";

// "Use the video's thumbnail" (docs/COURSES.md "Lesson thumbnails").
describe("video thumbnails", () => {
  it("YouTube: the video's own image for every link form", () => {
    for (const url of ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "https://youtube.com/shorts/dQw4w9WgXcQ"]) {
      expect(youtubeThumbnail(url)).toBe("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    }
    expect(youtubeThumbnail("https://vimeo.com/76979871")).toBeNull();
    expect(youtubeThumbnail("")).toBeNull();
  });

  it("Vimeo: from oEmbed, only Vimeo's own https image host", async () => {
    expect(isVimeoLink("https://vimeo.com/76979871")).toBe(true);
    expect(isVimeoLink("https://player.vimeo.com/video/76979871")).toBe(true);
    expect(isVimeoLink("https://example.com/76979871")).toBe(false);
    const asked: string[] = [];
    const ok = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ thumbnail_url: "https://i.vimeocdn.com/video/452001751-8216e0571c_1280" }));
    }) as unknown as typeof fetch;
    expect(await vimeoThumbnail("https://vimeo.com/76979871", ok)).toBe("https://i.vimeocdn.com/video/452001751-8216e0571c_1280");
    expect(asked[0]).toBe("https://vimeo.com/api/oembed.json?width=1280&url=https%3A%2F%2Fvimeo.com%2F76979871");
    const elsewhere = (async () => new Response(JSON.stringify({ thumbnail_url: "https://evil.test/x.png" }))) as unknown as typeof fetch;
    expect(await vimeoThumbnail("https://vimeo.com/76979871", elsewhere)).toBeNull();
    const missing = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    expect(await vimeoThumbnail("https://vimeo.com/76979871", missing)).toBeNull();
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await vimeoThumbnail("https://vimeo.com/76979871", down)).toBeNull();
    expect(await vimeoThumbnail("https://youtu.be/dQw4w9WgXcQ", ok)).toBeNull();
  });
});
