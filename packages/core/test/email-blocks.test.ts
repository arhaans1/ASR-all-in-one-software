import { describe, expect, it } from "vitest";
import { designText, emailDesignSchema, fillDesign, renderEmailHtml, renderEmailText, videoThumbnail, type BlockEmailDesign } from "../src/email-design";

const parse = (blocks: unknown[]) => emailDesignSchema.parse({ brandColor: "#0f766e", blocks }) as BlockEmailDesign;

describe("email video and social links blocks", () => {
  it("shows a video as its picture and a link (a YouTube video's own picture when none is given)", () => {
    const d = parse([{ id: "v", type: "video", url: "https://youtu.be/dQw4w9WgXcQ", caption: "▶ Watch the class" }]);
    const html = renderEmailHtml(d);
    expect(html).toContain('<a href="https://youtu.be/dQw4w9WgXcQ"><img src="https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg" alt="▶ Watch the class"');
    expect(html).toContain(">▶ Watch the class</a>");
    expect(renderEmailText(d)).toBe("Watch the class: https://youtu.be/dQw4w9WgXcQ");
    expect(videoThumbnail({ url: "https://vimeo.com/1", thumbnail: "" })).toBe("");
    // Another site without a picture: just the link. No link: nothing.
    expect(renderEmailHtml(parse([{ id: "v", type: "video", url: "https://vimeo.com/1" }]))).not.toContain("<img");
    expect(renderEmailHtml(parse([{ id: "v", type: "video", url: "https://", caption: "Nope" }]))).not.toContain("Nope");
    expect(emailDesignSchema.safeParse({ blocks: [{ id: "v", type: "video", url: "javascript:alert(1)" }] }).success).toBe(false);
  });

  it("shows social links as coloured buttons, skipping empty ones; merge tags are filled", () => {
    const d = parse([
      { id: "s", type: "social", links: [{ network: "instagram", url: "https://instagram.com/{{custom_values.handle}}" }, { network: "x", url: "https://" }, { network: "website", url: "https://smile.example.com" }] },
    ]);
    expect(designText(d)).toContain("{{custom_values.handle}}");
    const filled = fillDesign(d, (s) => s.replace("{{custom_values.handle}}", "smileclinic"));
    const html = renderEmailHtml(filled);
    expect(html).toContain('href="https://instagram.com/smileclinic" style="display:inline-block;padding:7px 14px;border-radius:999px;background:#E4405F');
    expect(html).toContain("background:#0f766e;"); // Website uses the brand colour
    expect(html).not.toContain(">X</a>");
    expect(renderEmailText(filled)).toBe("Instagram: https://instagram.com/smileclinic\nWebsite: https://smile.example.com");
    expect(renderEmailHtml(parse([{ id: "s", type: "social", links: [] }]))).not.toContain("999px");
    expect(emailDesignSchema.safeParse({ blocks: [{ id: "s", type: "social", links: [{ network: "myspace", url: "https://x.com" }] }] }).success).toBe(false);
    expect(emailDesignSchema.safeParse({ blocks: [{ id: "s", type: "social", links: Array(9).fill({ network: "x", url: "https://x.com" }) }] }).success).toBe(false);
  });
});
