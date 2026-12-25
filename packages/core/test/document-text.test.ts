import { describe, expect, it } from "vitest";
import { documentPalette, textMarkdownToHtml } from "../src";
import { cleanPdfText, documentTextPdf, keepHeadings, pdfText } from "../src/document-text";
import { contrastRatio } from "../src/portal-colors";

const look = documentPalette("#0f766e");
/** All text in a pdfmake tree, and the keys used. */
const flat = (node: unknown): string => (typeof node === "string" ? node : Array.isArray(node) ? node.map(flat).join("|") : node && typeof node === "object" ? Object.entries(node).filter(([k]) => ["text", "stack", "ul", "ol", "table", "body", "columns"].includes(k)).map(([, v]) => flat(v)).join("|") : "");

describe("documents' text as Markdown", () => {
  it("headings, bold, lists, dividers, callouts and tables", () => {
    const html = textMarkdownToHtml("## Goal\n\n**More** *leads*\n\n- one\n- two\n\n1. a\n2. b\n\n---\n\n> [!NOTE]\n> Read this\n\n| Phase | Fee |\n| --- | ---: |\n| Setup | 5 |");
    for (const part of ["<h2>Goal</h2>", "<strong>More</strong> <em>leads</em>", "<ul><li>one</li><li>two</li></ul>", "<ol><li>a</li><li>b</li></ol>", "<hr />", "<blockquote><p><strong>Note</strong><br />Read this</p></blockquote>", "<th>Phase</th>", '<td><p style="text-align:right">5</p></td>'])
      expect(html).toContain(part);
    expect(html).not.toMatch(/##|\*\*|\[!/);
  });

  it("plain text reads as it did: line breaks kept, nothing taken for formatting", () => {
    expect(textMarkdownToHtml("SCOPE\nLine two\n\n    Indented\nTotal\n-----\nA & B < C, 5 * 3 * 2, a_b_c, ~10~")).toBe("<p>SCOPE<br />Line two</p><p>    Indented<br />Total</p><hr /><p>A &amp; B &lt; C, 5 * 3 * 2, a_b_c, ~10~</p>");
    expect(textMarkdownToHtml("#1 agency\r\n[add the date]")).toBe("<p>#1 agency<br />[add the date]</p>");
    expect(textMarkdownToHtml("")).toBe("");
  });

  it("is safe: HTML shows as typed, unsafe links and pictures don't load", () => {
    const html = textMarkdownToHtml('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) ![pic](https://evil.example/p.png) [ok](https://example.com)\n\n<div onclick="x">hi</div>');
    expect(html).not.toMatch(/<script|<img|<div|href="javascript/i);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a target="_blank" href="https://evil.example/p.png" rel="noopener noreferrer nofollow">pic</a>');
    expect(html).toContain('href="https://example.com"');
  });

  it("the PDF gets the same blocks, without Markdown signs", () => {
    const content = documentTextPdf("## Goal\n\n**More** leads\n\n- one\n\n> Callout\n\n| A | B |\n| --- | --- |\n| 1 | 2 |", look);
    const text = flat(content);
    for (const part of ["Goal", "More", "one", "Callout", "A", "2"]) expect(text).toContain(part);
    expect(text).not.toMatch(/##|\*\*|---/);
    expect(content.filter((c) => "table" in c)).toHaveLength(2);
    expect(keepHeadings({ headlineLevel: 1, startPosition: { top: 760 } })).toBe(true);
    expect(keepHeadings({ headlineLevel: 1, startPosition: { top: 400 } })).toBe(false);
    expect(keepHeadings({ startPosition: { top: 760 } })).toBe(false);
  });

  it("signs the PDF's font lacks are swapped or left out; ₹, © and ordinary text stay", () => {
    expect(pdfText("\u2705 Done \ud83d\ude80 fast \u2192 \u20b95 \u00a9 A\u2122 #1 \ud83c\uddee\ud83c\uddf3")).toBe("\u221a Done fast \u203a \u20b95 \u00a9 A\u2122 #1 ");
    expect(cleanPdfText({ stack: ["\u2713 a"], table: { body: [[{ text: "\u2713 b" }]] }, image: "\u2713" })).toEqual({ stack: ["\u221a a"], table: { body: [[{ text: "\u221a b" }]] }, image: "\u2713" });
  });
});

describe("documents' colours", () => {
  it("text in the brand's colour stays readable, whatever the colour", () => {
    for (const color of ["#facc15", "#ffffff", "#000000", "#0f766e", null, "red"]) {
      const p = documentPalette(color);
      expect(contrastRatio(p.ink, p.tint)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
    }
    expect(documentPalette(null).accent).toBe("#334155");
    expect(documentPalette("#0F766E").accent).toBe("#0f766e");
  });
});
