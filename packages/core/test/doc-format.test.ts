import { describe, expect, it } from "vitest";
import { anchorCommentInHtml, cleanDocTitle, commentIdsInHtml, removeCommentMark, stripCommentMarks, docHtmlToMarkdown, docHtmlToText, docSnippet, markdownToDocHtml, sanitizeDocHtml, textToDocHtml, titleFromDoc } from "../src/doc-format";

describe("sanitizeDocHtml", () => {
  it("keeps the editor's tags and drops everything else", () => {
    const out = sanitizeDocHtml(
      `<h1 style="text-align:center;color:red" onclick="x()">Title</h1><script>alert(1)</script><p>Hi <b>bold</b> <i>it</i> <u>u</u> <del>gone</del> <a href="javascript:alert(1)">bad</a> <a href="https://x.com" target="_blank">ok</a></p><iframe src="https://evil"></iframe><h6>Small</h6><div>loose</div>`,
    );
    expect(out).toBe(
      `<h1 style="text-align:center">Title</h1><p>Hi <strong>bold</strong> <em>it</em> <u>u</u> <s>gone</s> <a rel="noopener noreferrer nofollow">bad</a> <a href="https://x.com" target="_blank" rel="noopener noreferrer nofollow">ok</a></p><h4>Small</h4>loose`,
    );
  });
  it("normalises the editor's checklists and drops the checkbox markup", () => {
    expect(sanitizeDocHtml(`<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked><span></span></label><div><p>Done</p></div></li></ul>`)).toBe(
      `<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li></ul>`,
    );
  });
  it("keeps images from https and inline image data only", () => {
    expect(sanitizeDocHtml(`<img src="https://a.com/x.png" alt="x"><img src="data:text/html;base64,AAAA"><img src="data:image/png;base64,iVBOR">`)).toBe(`<img src="https://a.com/x.png" alt="x" /><img src="data:image/png;base64,iVBOR" />`);
  });
});

describe("Markdown", () => {
  it("turns Markdown into the doc's HTML, checklists and tables included", () => {
    const html = markdownToDocHtml("# Hello\n\nSome **bold** and ~~old~~ text.\n\n- [x] Done\n- [ ] Todo\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> Quote\n\n```js\nconst a = 1;\n```\n");
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<s>old</s>");
    expect(html).toContain(`<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li><li data-type="taskItem" data-checked="false"><p>Todo</p></li></ul>`);
    expect(html).toContain("<table>");
    expect(html).toContain('<code class="language-js">');
    expect(html).toContain("<blockquote>");
  });
  it("reads a doc back as Markdown", () => {
    const html = `<h2>Plan</h2><p>Intro with <strong>bold</strong>, <em>italic</em>, <s>gone</s> and <a href="https://x.com">a link</a>.</p><ul><li><p>One</p></li><li><p>Two</p></li></ul><ol><li><p>First</p></li></ol><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li><li data-type="taskItem" data-checked="false"><p>Todo</p></li></ul><table><tbody><tr><th><p>Name</p></th><th><p>Price</p></th></tr><tr><td><p>Course</p></td><td><p>₹699 | off</p></td></tr></tbody></table><blockquote><p>Quote</p></blockquote><hr><pre><code class="language-js">const a = 1;</code></pre><p></p>`;
    expect(docHtmlToMarkdown(html)).toBe(
      [
        "## Plan",
        "",
        "Intro with **bold**, *italic*, ~~gone~~ and [a link](https://x.com).",
        "",
        "- One",
        "- Two",
        "",
        "1. First",
        "",
        "- [x] Done",
        "- [ ] Todo",
        "",
        "| Name | Price |",
        "| --- | --- |",
        "| Course | ₹699 \\| off |",
        "",
        "> Quote",
        "",
        "---",
        "",
        "```js",
        "const a = 1;",
        "```",
      ].join("\n"),
    );
  });
  it("splits a list that mixes bullets and checkboxes into a bullet list and a checklist", () => {
    expect(markdownToDocHtml("- one\n- [ ] two\n- [x] three\n- four")).toBe(
      `<ul><li>one</li></ul><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>two</p></li><li data-type="taskItem" data-checked="true"><p>three</p></li></ul><ul><li>four</li></ul>`,
    );
    expect(sanitizeDocHtml("<p>Hi</p><p></p><p></p>")).toBe("<p>Hi</p>");
  });
  it("survives a Markdown round trip", () => {
    const src = "# Title\n\nA paragraph with **bold**.\n\n- [ ] Task\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
    expect(docHtmlToMarkdown(markdownToDocHtml(src))).toBe(src);
  });
});

describe("text", () => {
  it("gives plain text, one line per block", () => {
    expect(docHtmlToText("<h1>A &amp; B</h1><p>One<br>Two</p><ul><li><p>x</p></li></ul><table><tr><td>1</td><td>2</td></tr></table>")).toBe("A & B\nOne\nTwo\nx\n1\t2");
    expect(textToDocHtml("Hi <there>\nline\n\nNext")).toBe("<p>Hi &lt;there&gt;<br>line</p><p>Next</p>");
    expect(docSnippet("a ".repeat(200), 10)).toBe("a a a a a…");
  });
  it("names a doc from its content", () => {
    expect(titleFromDoc("<p></p><h2>Offer page</h2><p>x</p>")).toBe("Offer page");
    expect(titleFromDoc("<p>First line</p>")).toBe("First line");
    expect(titleFromDoc("")).toBe("Untitled document");
    expect(cleanDocTitle("  a\n b ")).toBe("a b");
  });
});

describe("comment highlights", () => {
  const id = "3f6a4f0e-0000-4000-8000-000000000001";
  const id2 = "3f6a4f0e-0000-4000-8000-000000000002";
  it("keeps comment spans and unwraps other spans", () => {
    expect(sanitizeDocHtml(`<p><span style="color:red">a</span> <span data-comment="${id.toUpperCase()}">b</span> <span data-comment="x">c</span></p>`)).toBe(`<p>a <span data-comment="${id}">b</span> c</p>`);
  });
  it("anchors a quote across marks and entities, changing only spans", () => {
    const html = "<h2>Price</h2><p>Buy the <strong>₹699 course</strong> &amp; save&nbsp;today</p>";
    const out = anchorCommentInHtml(html, id, "the  ₹699 course\nmore")!;
    expect(out).toBe(`<h2>Price</h2><p>Buy <span data-comment="${id}">the </span><strong><span data-comment="${id}">₹699 course</span></strong> &amp; save&nbsp;today</p>`);
    expect(stripCommentMarks(out)).toBe(html);
    expect(anchorCommentInHtml(html, id, "& save today")).toBe(`<h2>Price</h2><p>Buy the <strong>₹699 course</strong> <span data-comment="${id}">&amp; save&nbsp;today</span></p>`);
    expect(anchorCommentInHtml(html, id, "Price Buy")).toBeNull();
    expect(anchorCommentInHtml(html, id, "missing")).toBeNull();
  });
  it("lists and removes highlights, leaving nested ones", () => {
    const html = `<p><span data-comment="${id}">a <span data-comment="${id2}">b</span></span> c</p>`;
    expect([...commentIdsInHtml(html)]).toEqual([id, id2]);
    expect(removeCommentMark(html, id)).toBe(`<p>a <span data-comment="${id2}">b</span> c</p>`);
    expect(removeCommentMark(html, id2)).toBe(`<p><span data-comment="${id}">a b</span> c</p>`);
  });
});
