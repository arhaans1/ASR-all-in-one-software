import { describe, expect, it } from "vitest";
import { inlineVideos } from "../src/inline-videos";

const src = (html: string) => /\ssrc="([^"]*)"/.exec(inlineVideos(html))?.[1];

describe("inlineVideos: Vimeo and YouTube frames play on the page (docs/CUSTOM-PAGES.md)", () => {
  it("turns watch, share and shorts links into the player's address", () => {
    expect(src('<iframe src="https://www.youtube.com/watch?v=dQw4w9WgXcQ&amp;t=42s"></iframe>')).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&amp;start=42&amp;playsinline=1");
    expect(src("<iframe src='https://youtu.be/dQw4w9WgXcQ'></iframe>")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&amp;playsinline=1");
    expect(src("<iframe src=https://youtube.com/shorts/dQw4w9WgXcQ></iframe>")).toContain("/embed/dQw4w9WgXcQ?");
    expect(src('<iframe src="https://vimeo.com/76979871"></iframe>')).toBe("https://player.vimeo.com/video/76979871");
    expect(src('<iframe src="https://vimeo.com/76979871/8272103f6e"></iframe>')).toBe("https://player.vimeo.com/video/76979871?h=8272103f6e");
  });

  it("keeps a player's own settings, adding only what's missing", () => {
    const html = inlineVideos('<iframe class="v" src="https://player.vimeo.com/video/76979871?h=abc123&amp;autoplay=1&amp;muted=1" allow="autoplay" title="Our video"></iframe>');
    expect(html).toContain('src="https://player.vimeo.com/video/76979871?h=abc123&amp;autoplay=1&amp;muted=1"');
    expect(html).toContain('class="v"');
    expect(html).toContain('title="Our video"');
    expect(html).toContain('allow="autoplay; fullscreen; encrypted-media; picture-in-picture"');
    expect(html).toMatch(/ allowfullscreen[ >]/);
    expect(html).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    expect(src('<iframe src="https://www.youtube.com/embed/videoseries?list=PL1&amp;autoplay=1"></iframe>')).toBe("https://www.youtube.com/embed/videoseries?list=PL1&amp;autoplay=1&amp;playsinline=1");
    expect(src('<iframe src="//www.youtube.com/embed/dQw4w9WgXcQ"></iframe>')).toBe("https://www.youtube.com/embed/dQw4w9WgXcQ?playsinline=1");
  });

  it("gives the player a referrer (YouTube's Error 153 without one), and is stable when run twice", () => {
    const once = inlineVideos('<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" referrerpolicy="no-referrer"></iframe>');
    expect(once).not.toContain("no-referrer\"");
    expect(once.match(/referrerpolicy/g)).toHaveLength(1);
    expect(inlineVideos(once)).toBe(once);
  });

  it("leaves everything else exactly as written", () => {
    for (const html of [
      '<iframe src="https://maps.google.com/maps?q=youtube"></iframe>',
      '<iframe src="https://evil.example/?u=https://vimeo.com/76979871"></iframe>',
      '<iframe src="https://youtube.com.evil.example/embed/dQw4w9WgXcQ"></iframe>',
      '<iframe src="https://vimeo.com/about"></iframe>',
      '<iframe data-src="https://player.vimeo.com/video/76979871"></iframe>',
      '<iframe srcdoc="<p>x</p>" src="https://player.vimeo.com/video/76979871"></iframe>',
      '<script>var h = \'<iframe src="https://youtu.be/dQw4w9WgXcQ"></iframe>\'</script>',
      '<!-- <iframe src="https://youtu.be/dQw4w9WgXcQ"></iframe> -->',
      '<textarea><iframe src="https://youtu.be/dQw4w9WgXcQ"></iframe></textarea>',
      '<a href="https://youtu.be/dQw4w9WgXcQ">Watch</a>',
    ])
      expect(inlineVideos(html)).toBe(html);
  });
});
