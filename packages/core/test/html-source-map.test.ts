import { describe, expect, it } from "vitest";
import { applyPreviewImageEdit, applyPreviewTextEdit, mapHtmlSource } from "../src/html-source-map";

const PAGE = `<!doctype html>
<html><head><title>Hi</title><style>h1{color:red}</style></head>
<body>
  <section class="hero">
    <H1>Grow your <b>clinic</b> &amp; practice</H1>
    <p>First line<br>second line
    <img src="https://x.test/a.png" srcset="a 1x, b 2x" alt="A">
    <button type="submit">Book now</button>
  </section>
  <script>var a = "<p>not page text</p>";</script>
</body></html>`;

describe("HTML source map (click-to-edit in the HTML editor)", () => {
  it("annotates elements with their place in the code, marking the ones whose text can be typed over", () => {
    const { annotated, spans } = mapHtmlSource(PAGE);
    const tags = spans.map((s) => `${s.tag}${s.editable ? "*" : ""}`);
    expect(tags).toEqual(["section", "h1*", "b*", "p", "br", "img", "button*"]);
    // Nothing in head or scripts, and the code is the same apart from the attributes.
    expect(annotated.replace(/\sdata-asr-(src="\d+"|text)/g, "")).toBe(PAGE);
    expect(annotated).toContain(`<H1 data-asr-src="1" data-asr-text>Grow`);
    const h1 = spans[1]!;
    expect(PAGE.slice(h1.innerStart, h1.innerEnd!)).toBe("Grow your <b>clinic</b> &amp; practice");
    expect(PAGE.slice(h1.start, h1.end)).toBe("<H1>Grow your <b>clinic</b> &amp; practice</H1>");
    // <p> has no closing tag: it can be found but not typed over.
    expect(spans[3]!.innerEnd).toBeNull();
  });

  it("writes text and image changes back into just that element", () => {
    const { spans } = mapHtmlSource(PAGE);
    const text = applyPreviewTextEdit(PAGE, spans, 1, { text: "Grow <fast> & calm" })!;
    expect(text).toContain("<H1>Grow &lt;fast&gt; &amp; calm</H1>");
    const rich = applyPreviewTextEdit(PAGE, spans, 1, { html: 'Grow your <b data-asr-src="2" data-asr-text>own</b> clinic' })!;
    expect(rich).toContain("<H1>Grow your <b>own</b> clinic</H1>");
    expect(applyPreviewTextEdit(PAGE, spans, 6, { text: "Reserve" })).toContain(`<button type="submit">Reserve</button>`);
    expect(applyPreviewTextEdit(PAGE, spans, 3, { text: "x" })).toBeNull();
    expect(applyPreviewTextEdit(PAGE, spans, 99, { text: "x" })).toBeNull();

    const img = applyPreviewImageEdit(PAGE, spans, 5, 'https://cdn.test/new.webp?a=1&b="2"')!;
    expect(img).toContain(`<img src="https://cdn.test/new.webp?a=1&amp;b=&quot;2&quot;" alt="A">`);
    expect(applyPreviewImageEdit(PAGE, spans, 5, "javascript:alert(1)")).toBeNull();
    expect(applyPreviewImageEdit(PAGE, spans, 1, "https://x.test/b.png")).toBeNull();
  });
});
