import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Paid VSL watch pages (docs/FUNNELS.md "Hide until the video unlocks", "Your own Book button"): while the video is
// locked, nothing of the gated parts, the player's own button or the booking link reaches the visitor (server HTML,
// the page data the browser takes over with); once unlocked they're there at once (a return visit, another device),
// and /api/vsl/watch sends them live, only after app.vsl_watch said the video is unlocked.
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
vi.mock("server-only", () => ({}));
process.env.APP_URL = "https://crm.asrmediapro.com";
// No database: every query fails, so links are worked out from what's known without it (vslBookLink's fallback).
const noDb = new Proxy({}, { get: () => { throw new Error("no database in this test"); } });
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => null, withAnon: async (_db: unknown, fn: (tx: unknown) => unknown) => fn(noDb), withService: async (_db: unknown, fn: (tx: unknown) => unknown) => fn(noDb) }));
vi.mock("@/lib/page-forms", () => ({ loadPageForms: async () => ({}), loadPageCalendars: async () => ({}), loadPageReviews: async () => null }));
vi.mock("@/components/site-chrome", () => ({ loadSiteChrome: async () => null }));
const core = vi.hoisted(() => ({ beat: null as null | { unlocked: boolean; watched: number }, contact: null as string | null, page: null as unknown }));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    recordVslWatch: async () => core.beat,
    verifyVslWatchToken: () => core.contact,
    getPublishedPage: async () => core.page,
  };
});

const { parsePageContent, CONTACT_LINK_PARAM } = await import("@asr/core");
const { litePageDocument } = await import("@/lib/page-lite-document");
const { PageRenderer } = await import("@/components/page/page-renderer");
const { unlockedContent, unlockedPlayer, visitorContent, vslReveal } = await import("@/lib/vsl-reveal");
const { vslClient } = await import("@/lib/vsl-pass");
const { POST } = await import("@/app/api/vsl/watch/route");

const SUB = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";
const PAGE = "8779f2dc-8ffe-4ccb-a6db-1860862615ab";
const CONTACT = "4d2f7c1e-1111-4222-8333-444455556666";
const BOOK = `https://crm.asrmediapro.com/p/${SUB}/book-call`;
const SECRETS = ["SECRET OFFER STACK", "SECRET HEADLINE", "SECRET BUTTON", "unlockButtonHtml", "{href}", "book-call"];

const player = { heading: "Your training", subheading: null, videoUrl: "https://cdn.test/v.mp4", unlockMinutes: 1, ctaLabel: "Book your call", ctaHref: BOOK, unlockTag: null, lockedText: "Buy to watch", unlockButtonHtml: '<a href="{href}" target="_blank" class="b">SECRET BUTTON</a><style>.b{color:red}</style>' };
const content = (unlockButtonHtml: string | null = player.unlockButtonHtml) =>
  parsePageContent({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Watch", description: "" },
    root: [
      { id: "vsl", type: "vsl_watch", props: { ...player, unlockButtonHtml } },
      { id: "code1", type: "code", props: { html: "<h2>SECRET OFFER STACK</h2>" }, hideUntilVideoUnlocks: true },
      {
        id: "s1",
        type: "section",
        props: {},
        hideUntilVideoUnlocks: true,
        children: [
          { id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [
            { id: "h1", type: "heading", props: { text: "SECRET HEADLINE", level: 2 } },
            { id: "b1", type: "button", props: { label: "Book now", href: BOOK } },
          ] }] },
        ],
      },
      { id: "faq", type: "faq", props: { heading: "Questions", items: [{ question: "Open question?", answer: "Open answer." }] } },
    ],
  });
const page = (c = content()) => ({ id: PAGE, title: "Watch", slug: "watch", businessName: "Biz", content: c }) as never;
/** The light page's document (the live page's HTML, natives included), with its page data. */
async function render(c: ReturnType<typeof content>, vsl: unknown, clientDomain = false) {
  vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
  const doc = await litePageDocument({ subAccountId: SUB, page: page(c), clientDomain, cached: false, vsl } as never);
  const data = JSON.parse(/<script id="asr-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc)![1]!);
  return { doc, html: doc.replace(/<script[\s\S]*?<\/script>/g, ""), data };
}
const access = (unlocked: boolean) => ({ token: `${CONTACT}.sig`, firstName: "Asha", watched: unlocked ? 60 : 5, position: 5, unlockSeconds: 60, unlocked });
const opts = (clientDomain: boolean, host: string) => ({ subAccountId: SUB, clientDomain, contactId: CONTACT, host });

beforeEach(() => {
  core.beat = null;
  core.contact = null;
  core.page = null;
});
afterEach(() => vi.unstubAllGlobals());

describe("before the video unlocks, the server holds everything back", () => {
  it("the light page's HTML and its page data have only empty markers", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    const vsl = vslClient(PAGE, access(false) as never, { bookHref: "https://x.test/should-not-show", buttonHtml: "<b>should not show</b>" }, { subAccountId: SUB, slug: "watch" });
    expect(vsl.bookHref).toBeNull();
    expect(vsl.buttonHtml).toBeNull();
    const doc = await litePageDocument({ subAccountId: SUB, page: page(), clientDomain: false, cached: false, vsl } as never);
    for (const s of [...SECRETS, "should not show", "should-not-show"]) expect(doc, s).not.toContain(s);
    expect(doc).toContain("Open question?");
    const data = JSON.parse(/<script id="asr-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc)![1]!);
    const root = data.data.content.root as { id: string; props: object; children?: unknown[]; hideUntilVideoUnlocks?: boolean }[];
    expect(root.filter((n) => n.hideUntilVideoUnlocks)).toEqual([
      { id: "code1", type: "code", props: {}, hideUntilVideoUnlocks: true },
      { id: "s1", type: "section", props: {}, hideUntilVideoUnlocks: true },
    ]);
    expect(data.data.vsl.address).toEqual({ s: SUB, p: "watch" });
  });

  it("the React render (cached and uncached pages) shows the slots, not the parts", () => {
    const html = renderToStaticMarkup(createElement(PageRenderer, { content: visitorContent(content(), false), businessName: "Biz", vsl: vslClient(PAGE, access(false) as never, null, { subAccountId: SUB, slug: "watch" }) }));
    for (const s of SECRETS) expect(html, s).not.toContain(s);
    expect(html).toContain("data-vsl-slot");
    expect(html).toContain("Open question?");
    expect(html).not.toContain("<asr-vsl-button");
  });
});

describe("once unlocked (a return visit, another device), everything renders at once", () => {
  it("the page has the parts and the player's own button, with the booking link on the app's address", async () => {
    const whole = await unlockedContent(content(), opts(false, "crm.asrmediapro.com"));
    const button = await unlockedPlayer(content(), opts(false, "crm.asrmediapro.com"));
    expect(button.bookHref).toContain(`/p/${SUB}/book-call?${CONTACT_LINK_PARAM}=`);
    expect(button.buttonHtml).toContain(`href="${button.bookHref!.replace(/&/g, "&amp;")}"`);
    expect(button.buttonHtml).not.toContain("target");
    expect(button.buttonHtml).toContain("SECRET BUTTON");
    const { html, data } = await render(whole, vslClient(PAGE, access(true) as never, button, { subAccountId: SUB, slug: "watch" }));
    expect(html).toContain("SECRET HEADLINE");
    expect(html).toContain("<asr-vsl-button");
    expect(html).not.toContain("data-vsl-slot");
    expect(JSON.stringify(data.data.content.root)).toContain("SECRET OFFER STACK");
    expect(data.data.vsl.buttonHtml).toBe(button.buttonHtml);
    expect(data.data.vsl.bookHref).toBe(button.bookHref);
    // The gated button's own link is the buyer's too.
    expect(html).toMatch(new RegExp(`href="https://crm.asrmediapro.com/p/${SUB}/book-call\\?${CONTACT_LINK_PARAM}=[^"]+"`));
  });

  it("on the funnel's own domain the links stay on it (never the app's address), with the contact link and no new tab", async () => {
    const button = await unlockedPlayer(content(), opts(true, "lp.client.in"));
    expect(button.bookHref).toMatch(new RegExp(`^/book-call\\?${CONTACT_LINK_PARAM}=`));
    expect(button.buttonHtml).not.toContain("crm.asrmediapro.com");
    expect(button.buttonHtml).not.toContain("target");
    const whole = await unlockedContent(content(), opts(true, "lp.client.in"));
    const gated = JSON.stringify(whole.root!.filter((n) => n.hideUntilVideoUnlocks));
    expect(gated).not.toContain("crm.asrmediapro.com");
    expect(gated).toContain(`"/book-call?${CONTACT_LINK_PARAM}=`);
    // The default button (no own HTML) and the revealed button are relative links on that domain: the same tab.
    const plain = await unlockedContent(content(null), opts(true, "lp.client.in"));
    const { html } = await render(plain, vslClient(PAGE, access(true) as never, { bookHref: button.bookHref, buttonHtml: null }, { subAccountId: SUB, slug: "watch" }), true);
    const links = [...html.matchAll(/<a [^>]*href="(\/book-call[^"]*)"[^>]*>/g)];
    expect(links).toHaveLength(2);
    for (const l of links) expect(l[0]).not.toContain("target");
  });

  it("an empty, broken or unusable own button falls back to the default Book button", async () => {
    for (const unlockButtonHtml of [null, "", "   ", "<a href='https://elsewhere.test'>No placeholder</a>", "<script>location='{href}'</script>", "<div>{href}</div>"]) {
      const c = content(unlockButtonHtml);
      const button = await unlockedPlayer(c, opts(false, "crm.asrmediapro.com"));
      expect(button.buttonHtml, String(unlockButtonHtml)).toBeNull();
      const html = renderToStaticMarkup(createElement(PageRenderer, { content: c, businessName: "Biz", vsl: vslClient(PAGE, access(true) as never, button, { subAccountId: SUB, slug: "watch" }) }));
      expect(html).not.toContain("<asr-vsl-button");
      expect(html).toContain("Book your call");
      expect(html).toContain(button.bookHref!.replace(/&/g, "&amp;"));
    }
  });
});

describe("/api/vsl/watch sends the held-back parts only once app.vsl_watch says unlocked", () => {
  const post = (body: Record<string, unknown>, host = "crm.asrmediapro.com") =>
    POST(new Request(`https://${host}/api/vsl/watch`, { method: "POST", headers: { host }, body: JSON.stringify(body) }));
  const beat = { page: PAGE, t: `${CONTACT}.sig`, s: 10, p: 70, a: SUB, g: "watch", r: 1 };

  it("still locked: the beat's answer and nothing else", async () => {
    core.beat = { unlocked: false, watched: 30 };
    core.contact = CONTACT;
    core.page = page();
    const out = await (await post(beat)).json();
    expect(out).toEqual({ unlocked: false, watched: 30 });
    expect(JSON.stringify(out)).not.toContain("SECRET");
  });

  it("unlocked: the gated parts, the style sheet, the booking link and the player's own button", async () => {
    core.beat = { unlocked: true, watched: 60 };
    core.contact = CONTACT;
    core.page = page();
    const out = (await (await post(beat)).json()) as { unlocked: boolean; reveal: { nodes: { id: string }[]; css: string; bookHref: string; buttonHtml: string } };
    expect(out.unlocked).toBe(true);
    expect(out.reveal.nodes.map((n) => n.id)).toEqual(["code1", "s1"]);
    expect(JSON.stringify(out.reveal.nodes)).toContain("SECRET HEADLINE");
    expect(out.reveal.css).toContain(".n-s1>.asr-sec-in");
    expect(out.reveal.bookHref).toContain(`${CONTACT_LINK_PARAM}=`);
    expect(out.reveal.buttonHtml).toContain("SECRET BUTTON");
    expect(out.reveal.buttonHtml).not.toContain("target");
  });

  it("no reveal unless asked with the page's address, for this page, with a valid token", async () => {
    core.beat = { unlocked: true, watched: 60 };
    core.contact = CONTACT;
    core.page = page();
    // Not asked (an old page script): the plain answer.
    expect(await (await post({ ...beat, r: undefined })).json()).toEqual({ unlocked: true, watched: 60 });
    // A bad address is ignored.
    expect(await (await post({ ...beat, a: "not-a-uuid" })).json()).toEqual({ unlocked: true, watched: 60 });
    // Another page at that address: nothing.
    core.page = { ...(page() as object), id: "00000000-0000-4000-8000-000000000000" };
    expect((await (await post(beat)).json()).reveal).toBeNull();
    // The token doesn't check out for the page.
    core.page = page();
    core.contact = null;
    expect(await (await post(beat)).json()).toEqual({ unlocked: true, watched: 60 });
    // No access at all.
    core.beat = null;
    expect((await post(beat)).status).toBe(403);
  });

  it("vslReveal itself refuses HTML pages", async () => {
    core.page = { ...(page() as object), content: { html: "<p>x</p>", sections: [], theme: {}, seo: {} } };
    expect(await vslReveal({ pageId: PAGE, subAccountId: SUB, slug: "watch", contactId: CONTACT, host: "crm.asrmediapro.com" })).toBeNull();
  });
});
