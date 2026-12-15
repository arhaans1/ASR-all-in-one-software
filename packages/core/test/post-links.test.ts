import { describe, expect, it } from "vitest";
import { firstVideoLink, linkHref, textLinks, textParts } from "../src/post-links";

const roundTrip = (s: string) => textParts(s).map((p) => p.text).join("");

describe("textParts", () => {
  it("finds http(s) and www. addresses and keeps the text unchanged", () => {
    const s = "See https://example.com/a(b). And (www.foo.org/x)! Then http://bar.io, done";
    expect(roundTrip(s)).toBe(s);
    expect(textLinks(s)).toEqual(["https://example.com/a(b)", "https://www.foo.org/x", "http://bar.io/"]);
  });

  it("leaves sentence punctuation and quotes outside the link", () => {
    expect(textLinks('"https://a.com/x?y=1&z=2#f". Next')).toEqual(["https://a.com/x?y=1&z=2#f"]);
    expect(textLinks("Ends with https://a.com/page...")).toEqual(["https://a.com/page"]);
  });

  it("makes no link of other schemes, hosts without a dot, or nothing", () => {
    expect(textLinks("mailto:a@b.com javascript:alert(1) http://localhost:3000 www.")).toEqual([]);
    expect(textParts("")).toEqual([]);
    expect(textParts("just text")).toEqual([{ text: "just text" }]);
  });

  it("keeps line breaks around links", () => {
    const s = "Line one\nhttps://a.com\nline three";
    expect(textParts(s)).toEqual([{ text: "Line one\n" }, { text: "https://a.com", href: "https://a.com/" }, { text: "\nline three" }]);
  });
});

describe("linkHref", () => {
  it("adds https to www. addresses", () => {
    expect(linkHref("www.example.com")).toBe("https://www.example.com/");
    expect(linkHref("ftp://example.com")).toBeNull();
  });
});

describe("firstVideoLink", () => {
  it("is the first YouTube, Vimeo or Loom link", () => {
    expect(firstVideoLink("Read https://a.com then watch https://youtu.be/dQw4w9WgXcQ, and https://vimeo.com/123456789")).toEqual({ url: "https://youtu.be/dQw4w9WgXcQ", provider: "YouTube" });
    expect(firstVideoLink("https://www.loom.com/share/0123456789abcdef0123")?.provider).toBe("Loom");
    expect(firstVideoLink("https://vimeo.com/123456789.")?.url).toBe("https://vimeo.com/123456789");
  });

  it("skips video files, Drive links and plain pages", () => {
    expect(firstVideoLink("https://cdn.example.com/a.mp4 https://drive.google.com/file/d/abcdefghijklmnop/view https://example.com")).toBeNull();
    expect(firstVideoLink(null)).toBeNull();
  });
});
