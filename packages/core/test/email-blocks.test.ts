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

  it("image + text: two columns that stack on phones, picture on the chosen side; parts left out when empty", () => {
    const d = parse([
      { id: "it", type: "imagetext", src: "https://cdn.example.com/smile.jpg", alt: "Smile", imageSide: "right", heading: "Whitening for {{contact.first_name}}", text: "One **visit**.", buttonLabel: "Book", buttonUrl: "https://smile.example.com/book" },
    ]);
    const filled = fillDesign(d, (s) => s.replace("{{contact.first_name}}", "Asha"));
    const html = renderEmailHtml(filled);
    expect(html).toContain('<td dir="rtl" style="padding:0 20px;font-size:0;text-align:center">');
    expect(html.match(/display:inline-block;width:100%;max-width:280px/g)).toHaveLength(2);
    expect(html).toContain('<img src="https://cdn.example.com/smile.jpg" alt="Smile" width="256"');
    expect(html).toContain(">Whitening for Asha</h3>");
    expect(html).toContain("One <strong>visit</strong>.");
    expect(html).toContain('href="https://smile.example.com/book"');
    expect(html).toContain("<!--[if mso]>");
    // The picture comes first in the code, so it's on top when stacked.
    expect(html.indexOf("smile.jpg")).toBeLessThan(html.indexOf("Whitening"));
    expect(renderEmailText(filled)).toBe("Whitening for Asha\nOne visit.\nBook: https://smile.example.com/book");
    expect(designText(d)).toContain("{{contact.first_name}}");

    // Picture on the left by default; without a picture just the words, without words just the picture, neither: nothing.
    expect(renderEmailHtml(parse([{ id: "a", type: "imagetext", src: "https://cdn.example.com/a.jpg", heading: "Hi" }]))).toContain('<td dir="ltr" style="padding:0 20px;font-size:0');
    const noPic = renderEmailHtml(parse([{ id: "a", type: "imagetext", src: "https://", heading: "Only words" }]));
    expect(noPic).toContain("Only words");
    expect(noPic).not.toContain("max-width:280px");
    expect(renderEmailHtml(parse([{ id: "a", type: "imagetext", src: "https://cdn.example.com/a.jpg", heading: "" }]))).not.toContain("max-width:280px");
    expect(renderEmailHtml(parse([{ id: "a", type: "imagetext", src: "https://", heading: "", text: "" }]))).not.toContain("<h3");
    // A button needs both a label and a link.
    expect(renderEmailHtml(parse([{ id: "a", type: "imagetext", src: "https://", heading: "x", buttonLabel: "Go", buttonUrl: "https://" }]))).not.toContain(">Go</a>");
    expect(emailDesignSchema.safeParse({ blocks: [{ id: "a", type: "imagetext", src: "javascript:alert(1)" }] }).success).toBe(false);
  });
});

describe("email product and coupon blocks", () => {
  it("product: a card with picture, name, price, description and a Buy now button; merge tags filled, text escaped", () => {
    const d = parse([
      { id: "p", type: "product", productId: "x", src: "https://cdn.example.com/kit.jpg", name: "Smile <Kit>", price: "₹1,999", description: "For **{{contact.first_name}}**.", url: "https://app.example.com/pay/abc" },
    ]);
    const filled = fillDesign(d, (s) => s.replace("{{contact.first_name}}", "Asha"));
    const html = renderEmailHtml(filled);
    expect(html).toContain('<a href="https://app.example.com/pay/abc"><img src="https://cdn.example.com/kit.jpg" alt="Smile &lt;Kit&gt;"');
    expect(html).toContain(">Smile &lt;Kit&gt;</h3>");
    expect(html).toContain(">₹1,999</p>");
    expect(html).toContain("For <strong>Asha</strong>.");
    expect(html).toContain(">Buy now</a>");
    expect(html).toContain("border:1px solid #e5e5ea;border-radius:12px");
    expect(renderEmailText(filled)).toBe("Smile <Kit> - ₹1,999\nFor Asha.\nBuy now: https://app.example.com/pay/abc");
    expect(designText(d)).toContain("{{contact.first_name}}");

    // No link: no button (and the picture isn't a link); no name and no link: nothing.
    const noLink = renderEmailHtml(parse([{ id: "p", type: "product", name: "Kit", price: "₹10" }]));
    expect(noLink).toContain(">Kit</h3>");
    expect(noLink).not.toContain("Buy now");
    expect(renderEmailHtml(parse([{ id: "p", type: "product", price: "₹10" }]))).not.toContain("₹10");
    expect(emailDesignSchema.safeParse({ blocks: [{ id: "p", type: "product", name: "x", url: "javascript:alert(1)" }] }).success).toBe(false);
  });

  it("coupon: the code in a dashed box with a heading, text and an optional button; left out without a code", () => {
    const d = parse([{ id: "c", type: "coupon", code: "DIWALI{{custom_values.year}}", text: "20% off till Sunday.", buttonLabel: "Shop now", url: "https://smile.example.com/shop", color: "#e11d48" }]);
    const filled = fillDesign(d, (s) => s.replace("{{custom_values.year}}", "26"));
    const html = renderEmailHtml(filled);
    expect(html).toContain("border:2px dashed #e11d48");
    expect(html).toContain(">A gift for you</p>");
    expect(html).toContain("letter-spacing:3px;color:#e11d48\">DIWALI26</p>");
    expect(html).toContain("20% off till Sunday.");
    expect(html).toContain('href="https://smile.example.com/shop"');
    expect(renderEmailText(filled)).toBe("A gift for you\nCode: DIWALI26\n20% off till Sunday.\nShop now: https://smile.example.com/shop");
    expect(designText(d)).toContain("{{custom_values.year}}");

    expect(renderEmailHtml(parse([{ id: "c", type: "coupon", code: "  " }]))).not.toContain("dashed");
    expect(renderEmailText(parse([{ id: "c", type: "coupon", code: "" }]))).toBe("");
    // A button needs a label and a link.
    expect(renderEmailHtml(parse([{ id: "c", type: "coupon", code: "X", url: "https://a.example.com" }]))).not.toContain('href="https://a.example.com"');
  });
});
