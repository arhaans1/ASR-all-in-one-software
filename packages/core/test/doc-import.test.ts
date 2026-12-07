import { profiles, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  applyCommentMarkers,
  convertDocx,
  createAgency,
  createImportedDoc,
  createSubAccount,
  docOriginalPath,
  getDoc,
  googleDocExportUrl,
  listDocComments,
  titleFromFileName,
} from "../src";
import { comment, docx, image, para, run } from "./docx-fixture";

/** docs/DOCS.md "Import and export" */
describe("Word import (conversion)", () => {
  it("keeps headings, formatting, links, quotes, tables and images; the title comes from the file", async () => {
    const png = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#3366ff" } }).png().toBuffer();
    const file = await docx({
      title: "Calm Kids sales page",
      png,
      body: [
        para(run("Calm Kids"), "Title"),
        para(run("Why parents love it"), "Heading1"),
        para(`${run("Bold", "<w:b/>")}${run(", ")}${run("italic", "<w:i/>")}${run(", ")}${run("underlined", '<w:u w:val="single"/>')}${run(" and ")}${run("struck", "<w:strike/>")}${run(".")}`),
        para(`${run("See ")}<w:hyperlink r:id="rIdL">${run("the offer")}</w:hyperlink>`),
        para(run("It changed our evenings."), "Quote"),
        `<w:tbl><w:tr><w:tc>${para(run("Plan"))}</w:tc><w:tc>${para(run("₹699 &amp; more"))}</w:tc></w:tr></w:tbl>`,
        para(image("rIdI")),
      ].join(""),
    });
    const doc = await convertDocx(file);
    expect(doc.title).toBe("Calm Kids sales page");
    expect(doc.warnings).toEqual([]);
    expect(doc.comments).toEqual([]);
    const withoutImage = doc.html.replace(/src="data:image\/webp;base64,[^"]+"/, 'src="…"');
    expect(withoutImage).toBe(
      "<h1>Calm Kids</h1><h1>Why parents love it</h1>" +
        "<p><strong>Bold</strong>, <em>italic</em>, <u>underlined</u> and <s>struck</s>.</p>" +
        '<p>See <a href="https://example.com/offer" rel="noopener noreferrer nofollow">the offer</a></p>' +
        "<blockquote><p>It changed our evenings.</p></blockquote>" +
        "<table><tr><td><p>Plan</p></td><td><p>₹699 &amp; more</p></td></tr></table>" +
        '<p><img alt="Logo" src="…" /></p>',
    );
    // The image is re-encoded and at most 1400 px wide.
    const src = /src="data:image\/webp;base64,([^"]+)"/.exec(doc.html)![1]!;
    expect((await sharp(Buffer.from(src, "base64")).metadata()).width).toBe(1400);
  });

  it("brings comments in on the same text, with replies and resolved state", async () => {
    const file = await docx({
      body: [
        // Word writes a range start between paragraphs when the comment starts at a paragraph's beginning.
        `<w:commentRangeStart w:id="0"/>${para(`${run("Join ")}${run("today", "<w:b/>")}<w:commentRangeEnd w:id="0"/>${run(" for ₹699.")}`)}`,
        para(`${run("Only ")}<w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>${run("ten seats")}<w:commentRangeEnd w:id="2"/><w:commentRangeEnd w:id="1"/>${run(" left.")}`),
        para(`<w:commentRangeStart w:id="3"/>${run("Across")}`),
        para(`${run("two lines")}<w:commentRangeEnd w:id="3"/>`),
      ].join(""),
      comments: [
        comment("0", "Asha Rao", "Say \"this week\"?", "A0"),
        comment("1", "Ravi", "Is this true?", "A1"),
        comment("2", "Asha Rao", "Yes, we cap it.", "A2"),
        comment("3", "", "Join these", "A3"),
      ].join(""),
      commentsExtended: '<w15:commentEx w15:paraId="A0" w15:done="1"/><w15:commentEx w15:paraId="A1" w15:done="0"/><w15:commentEx w15:paraId="A2" w15:paraIdParent="A1" w15:done="0"/>',
    });
    const doc = await convertDocx(file);
    const [c0, c1, c3] = doc.comments;
    expect(doc.comments.map(({ id: _, date, ...c }) => ({ ...c, date: date?.toISOString() }))).toEqual([
      { author: "Asha Rao", date: "2026-12-01T10:00:00.000Z", text: 'Say "this week"?', quote: "Join today", resolved: true, replies: [] },
      { author: "Ravi", date: "2026-12-01T10:00:00.000Z", text: "Is this true?", quote: "ten seats", resolved: false, replies: [{ author: "Asha Rao", date: new Date("2026-12-01T10:00:00Z"), text: "Yes, we cap it." }] },
      { author: null, date: "2026-12-01T10:00:00.000Z", text: "Join these", quote: "Across two lines", resolved: false, replies: [] },
    ]);
    expect(doc.html).toBe(
      `<p><span data-comment="${c0!.id}">Join </span><strong><span data-comment="${c0!.id}">today</span></strong> for ₹699.</p>` +
        `<p>Only <span data-comment="${c1!.id}">ten seats</span> left.</p>` +
        `<p><span data-comment="${c3!.id}">Across</span></p><p><span data-comment="${c3!.id}">two lines</span></p>`,
    );
  });

  it("refuses files that aren't Word documents", async () => {
    await expect(convertDocx(Buffer.from("hello"))).rejects.toThrow("isn't a Word document");
    await expect(convertDocx(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))).rejects.toThrow("old Word file (.doc)");
    const zip = new JSZip();
    zip.file("a.txt", "x");
    await expect(convertDocx(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow("isn't a Word document");
  });

  it("helpers: markers, file names, Google Docs links", () => {
    const { html, quotes } = applyCommentMarkers("<p>a 7b&amp;c7 d 9x</p>", new Map([["7", "11111111-1111-4111-8111-111111111111"]]));
    expect(html).toBe('<p>a <span data-comment="11111111-1111-4111-8111-111111111111">b&amp;c</span> d x</p>');
    expect([...quotes]).toEqual([["11111111-1111-4111-8111-111111111111", "b&c"]]);
    expect(titleFromFileName("Sales_page v3.docx")).toBe("Sales page v3");
    expect(docOriginalPath("sub", "Rāga plan (final).docx")).toMatch(/^sub\/[0-9a-f-]{36}\/Raga-plan-final\.docx$/);
    expect(docOriginalPath("sub", "योजना.docx")).toMatch(/^sub\/[0-9a-f-]{36}\/document\.docx$/);
    expect(googleDocExportUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?usp=sharing")).toBe("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/export?format=docx");
    expect(googleDocExportUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBeNull();
    expect(googleDocExportUrl("https://example.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBeNull();
  });
});

describe("Word import (saved as a doc)", () => {
  let t: TestDb;
  let owner: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    await t.admin.update(profiles).set({ fullName: "Meera" }).where(eq(profiles.id, owner));
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("creates the doc with its comments (author named), replies and resolved threads, and keeps the original", async () => {
    const file = await docx({
      body: para(`<w:commentRangeStart w:id="1"/>${run("Book a free call")}<w:commentRangeEnd w:id="1"/>${run(" now.")}`) + para(`<w:commentRangeStart w:id="5"/>${run("FAQ")}<w:commentRangeEnd w:id="5"/>`),
      comments: comment("1", "Ravi", "Free or ₹99?", "B1") + comment("2", "Asha", "Free.", "B2") + comment("5", "Ravi", "Done", "B5"),
      commentsExtended: '<w15:commentEx w15:paraId="B1"/><w15:commentEx w15:paraId="B2" w15:paraIdParent="B1"/><w15:commentEx w15:paraId="B5" w15:done="1"/>',
    });
    const converted = await convertDocx(file);
    const original = { path: `${subAccountId}/x/Offer.docx`, name: "Offer.docx" };
    const { id, comments } = await as((tx) => createImportedDoc(tx, { agencyId, subAccountId, userId: owner }, converted, { fileName: "Offer.docx", source: "docx", original }));
    expect(comments).toBe(3);
    const doc = (await as((tx) => getDoc(tx, subAccountId, id)))!;
    expect([doc.title, doc.source, doc.originalPath, doc.originalName]).toEqual(["Offer", "docx", original.path, "Offer.docx"]);
    const threads = await as((tx) => listDocComments(tx, subAccountId, id, { html: doc.html }));
    expect(threads.map((th) => ({ body: th.body, quote: th.quote, anchored: th.anchored, resolved: !!th.resolvedAt, by: th.createdByName, replies: th.replies.map((r) => r.body) }))).toEqual([
      { body: "Ravi (Word): Free or ₹99?", quote: "Book a free call", anchored: true, resolved: false, by: "Meera", replies: ["Asha (Word): Free."] },
      { body: "Ravi (Word): Done", quote: "FAQ", anchored: true, resolved: true, by: "Meera", replies: [] },
    ]);
  });
});
