import { describe, expect, it } from "vitest";
import { fetchLinkPreview, linkPreviewProblem, parseLinkPreview } from "../src/community-feed-links";
import { checkCommunityFile, communityFileProblem, feedFilters, isCommunityFilePath } from "../src/community-feed";
import { tagSlug, parseBlockedWords } from "../src/community-tags";
import { highlightParts } from "../src/portal-search";

const publicDns = async () => ["93.184.216.34"];
const html = (head: string, type = "text/html; charset=utf-8", status = 200, headers: Record<string, string> = {}) =>
  new Response(`<html><head>${head}</head><body>hi</body></html>`, { status, headers: { "content-type": type, ...headers } });

describe("link previews (SSRF-safe)", () => {
  it("refuses private, local and odd addresses before fetching", async () => {
    const lookupTo = (ip: string) => async () => [ip];
    expect(await linkPreviewProblem("ftp://example.com/x", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("javascript:alert(1)", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://user:pw@example.com/", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://example.com:8080/", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://localhost/", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://127.0.0.1/", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://[::1]/", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("http://169.254.169.254/latest/meta-data", publicDns)).toBeTruthy();
    expect(await linkPreviewProblem("https://internal.example.com/", lookupTo("10.0.0.5"))).toBeTruthy();
    expect(await linkPreviewProblem("https://rebind.example.com/", async () => ["93.184.216.34", "192.168.1.1"])).toBeTruthy();
    expect(await linkPreviewProblem("https://example.com/a", publicDns)).toBeNull();
    expect(await linkPreviewProblem("http://example.com/a", publicDns)).toBeNull();
  });

  it("re-checks every redirect and never follows one to a private address", async () => {
    const calls: string[] = [];
    const lookup = async (host: string) => (host === "evil.example" ? ["10.1.2.3"] : ["93.184.216.34"]);
    const f = (async (url: string, init: RequestInit) => {
      calls.push(url);
      expect(init.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "http://evil.example/secret" } });
    }) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/", { fetch: f, lookup })).toBeNull();
    expect(calls).toEqual(["https://example.com/"]);
  });

  it("reads Open Graph tags, falls back to <title>, and keeps only https images", async () => {
    const f = (async () =>
      html(
        `<meta property="og:title" content="A &amp; B"><meta property="og:description" content="Desc &#39;here&#39;"><meta property="og:image" content="/img.png"><meta property="og:site_name" content="Site">`,
      )) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/page", { fetch: f, lookup: publicDns })).toEqual({
      url: "https://example.com/page", title: "A & B", description: "Desc 'here'", image_url: "https://example.com/img.png", site_name: "Site",
    });
    expect(parseLinkPreview(`<title>Plain</title><meta property="og:image" content="http://x.com/a.png">`, "https://www.example.org/")).toEqual({
      url: "https://www.example.org/", title: "Plain", description: null, image_url: null, site_name: "example.org",
    });
    expect(parseLinkPreview(`<p>nothing</p>`, "https://example.org/")).toBeNull();
  });

  it("gives up on non-HTML, errors, huge pages and slow sites", async () => {
    const pdf = (async () => html("", "application/pdf")) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/a.pdf", { fetch: pdf, lookup: publicDns })).toBeNull();
    const err = (async () => html("<title>x</title>", "text/html", 500)) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/", { fetch: err, lookup: publicDns })).toBeNull();
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/", { fetch: boom, lookup: publicDns })).toBeNull();
    const slow = ((_u: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await fetchLinkPreview("https://example.com/", { fetch: slow, lookup: publicDns, timeoutMs: 50 })).toBeNull();
    // A big page is read only up to 512 KB (the tags at the top still count).
    const big = (async () => new Response(`<title>Big</title>${"x".repeat(2 * 1024 * 1024)}`, { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    expect((await fetchLinkPreview("https://example.com/", { fetch: big, lookup: publicDns }))?.title).toBe("Big");
  });
});

describe("rich post helpers", () => {
  it("feed filters from the address keep only known values", () => {
    expect(feedFilters({ tag: "wins", type: "image", saved: "1" })).toEqual({ tag: "wins", type: "image", saved: true });
    expect(feedFilters({ tag: "<script>", type: "gif", saved: "yes" })).toEqual({});
  });

  it("files are checked by their bytes; images become WebP; paths are the member's own", async () => {
    const pdf = Buffer.from("%PDF-1.4\n...");
    expect(await checkCommunityFile(pdf, "notes.pdf")).toMatchObject({ mime: "application/pdf", ext: "pdf", name: "notes.pdf" });
    expect((await checkCommunityFile(pdf, "renamed.txt")).name).toBe("renamed.pdf");
    await expect(checkCommunityFile(Buffer.from("<html><script>"), "evil.pdf")).rejects.toThrow(/PDF, Word/);
    await expect(checkCommunityFile(Buffer.alloc(0), "a.pdf")).rejects.toThrow(/empty/);
    expect(communityFileProblem({ name: "a.exe", size: 10 })).toMatch(/can't be attached/);
    expect(communityFileProblem({ name: "a.pdf", size: 26 * 1024 * 1024 })).toMatch(/25 MB/);
    expect(communityFileProblem({ name: "a.pdf", size: 10 })).toBeNull();
    const sub = "11111111-1111-4111-8111-111111111111";
    const me = "22222222-2222-4222-8222-222222222222";
    expect(isCommunityFilePath(sub, me, `${sub}/${me}/33333333-3333-4333-8333-333333333333.pdf`)).toBe(true);
    expect(isCommunityFilePath(sub, me, `${sub}/44444444-4444-4444-8444-444444444444/33333333-3333-4333-8333-333333333333.pdf`)).toBe(false);
    expect(isCommunityFilePath(sub, me, `${sub}/${me}/../x.pdf`)).toBe(false);
  });

  it("tags, blocked words and highlighting", () => {
    expect(tagSlug("Wins & Milestones!")).toBe("wins-milestones");
    expect(tagSlug("Café")).toBe("cafe");
    expect(tagSlug("!!!")).toBe("tag");
    expect(parseBlockedWords("Spam, scam\nSPAM\n ")).toEqual(["spam", "scam"]);
    expect(highlightParts("Zebra and zebras", "zebra")).toEqual([
      { text: "Zebra", hit: true }, { text: " and ", hit: false }, { text: "zebra", hit: true }, { text: "s", hit: false },
    ]);
    expect(highlightParts("a.b", ".")).toEqual([{ text: "a.b", hit: false }]);
  });
});
