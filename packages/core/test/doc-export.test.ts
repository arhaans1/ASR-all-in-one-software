import JSZip from "jszip";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { convertDocx, docBlocks, docExportFileName, docToDocx, docToPdf } from "../src";

/** docs/DOCS.md "Import and export" */
const png = async (w: number, h: number) => (await sharp({ create: { width: w, height: h, channels: 3, background: "#22aa66" } }).png().toBuffer()).toString("base64");

const html = async () =>
  `<h1>Calm Kids</h1><p style="text-align: center">Join for <strong>₹699</strong>, <em>today</em>, <u>only</u> <s>₹999</s> <a href="https://example.com/buy">buy</a>.</p>` +
  `<h2>What you get</h2><ul><li><p>Ten lessons</p><ul><li><p>With worksheets</p></li></ul></li><li><p>Live calls</p></li></ul>` +
  `<ol start="3"><li><p>Third</p></li><li><p>Fourth</p></li></ol>` +
  `<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Record videos</p></li><li data-type="taskItem" data-checked="false"><p>Launch</p></li></ul>` +
  `<blockquote><p>It changed our evenings.</p></blockquote><pre><code>npm run launch</code></pre><hr>` +
  `<table><tbody><tr><th><p>Plan</p></th><th><p>Price</p></th></tr><tr><td><p>Basic</p></td><td><p>₹699</p></td></tr></tbody></table>` +
  `<img src="data:image/png;base64,${await png(2400, 1200)}" alt="Banner"><img src="https://cdn.example.com/missing.png" alt="Logo">` +
  `<p>Comment <span data-comment="11111111-1111-4111-8111-111111111111">highlights</span> are dropped.</p>`;

describe("doc export", () => {
  it("reads the doc into blocks", async () => {
    const blocks = docBlocks(await html());
    expect(blocks.map((b) => b.t)).toEqual(["p", "p", "p", "list", "list", "list", "quote", "code", "hr", "table", "image", "image", "p"]);
    expect(blocks[1]).toMatchObject({ align: "center", runs: [{ text: "Join for " }, { text: "₹699", bold: true }, { text: ", " }, { text: "today", italic: true }, { text: ", " }, { text: "only", underline: true }, { text: " " }, { text: "₹999", strike: true }, { text: " " }, { text: "buy", link: "https://example.com/buy" }, { text: "." }] });
    expect(blocks[4]).toMatchObject({ kind: "number", start: 3 });
    expect(blocks[5]).toMatchObject({ kind: "task", items: [{ checked: true }, { checked: false }] });
  });

  it("writes a Word file that opens with the same content (round trip through the importer)", async () => {
    const downloads: string[] = [];
    const file = await docToDocx("Calm Kids", await html(), { download: async (url) => (downloads.push(url), Promise.reject(new Error("404"))) });
    expect(downloads).toEqual(["https://cdn.example.com/missing.png"]);
    const zip = await JSZip.loadAsync(file);
    expect(Object.keys(zip.files).filter((n) => n.startsWith("word/media/"))).toHaveLength(1);
    const back = await convertDocx(file);
    const text = back.html.replace(/src="data:[^"]+"/, 'src="…"');
    expect(text).toContain("<h1>Calm Kids</h1>");
    expect(text).toContain("<strong>₹699</strong>, <em>today</em>, <u>only</u> <s>₹999</s>");
    expect(text).toContain('<a href="https://example.com/buy" rel="noopener noreferrer nofollow"><u>buy</u></a>');
    expect(text).toContain("<h2>What you get</h2><ul><li>Ten lessons<ul><li>With worksheets</li></ul></li><li>Live calls</li></ul>");
    expect(text).toContain("<ol><li>Third</li><li>Fourth</li></ol>");
    expect(text).toContain("☑ Record videos");
    expect(text).toContain("<blockquote><p>It changed our evenings.</p></blockquote>");
    expect(text).toContain("<td><p>Basic</p></td><td><p>₹699</p></td>");
    expect(text).toContain('<img alt="Banner" src="…" />');
    // An image that couldn't be fetched becomes its link; comment highlights aren't part of the file.
    expect(text).toContain('<a href="https://cdn.example.com/missing.png" rel="noopener noreferrer nofollow"><u>Logo</u></a>');
    expect(text).toContain("<p>Comment highlights are dropped.</p>");
  });

  it("writes a PDF", async () => {
    const file = await docToPdf("Calm Kids", await html(), { download: () => Promise.reject(new Error("offline")) });
    expect(file.subarray(0, 5).toString()).toBe("%PDF-");
    expect(file.toString("latin1")).toContain("/Title");
    expect(file.length).toBeGreaterThan(20_000);
  });

  it("names the download", () => {
    expect(docExportFileName('Offer: "Calm Kids" v2/final', "docx")).toBe("Offer Calm Kids v2 final.docx");
    expect(docExportFileName("  ", "pdf")).toBe("Document.pdf");
  });
});
