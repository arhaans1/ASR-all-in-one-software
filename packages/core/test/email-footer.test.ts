import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { emailLogoSrc, footerAddress, renderMarketingFooterHtml, renderMarketingFooterText, wrapPlainEmailHtml } from "../src/email-footer";
import { marketingCompliance } from "../src/email-service";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

describe("marketing footer", () => {
  it("renders a small linked Unsubscribe phrase, never the raw URL, plus name and address", () => {
    const html = renderMarketingFooterHtml({
      businessName: "Smile Dental",
      address: "12 MG Road, Bengaluru 560001",
      unsubscribeUrl: "https://crm.example.test/u/abc.sig",
    });
    expect(html).toContain("font-size:12px");
    expect(html).toContain("color:#8a8a93");
    expect(html).toContain("text-align:center");
    expect(html).toContain("border-top:1px solid #e5e5ea");
    expect(html).toContain("Smile Dental<br>12 MG Road, Bengaluru 560001");
    expect(html).toMatch(/<a href="https:\/\/crm\.example\.test\/u\/abc\.sig"[^>]*>Unsubscribe<\/a>/);
    expect(html).not.toContain("Unsubscribe: https://");
    expect(html).not.toContain("<img");
  });

  it("shows an https logo with the business name as alt text, and ignores http logos", () => {
    const html = renderMarketingFooterHtml({
      businessName: "ASR Main",
      unsubscribeUrl: "https://crm.example.test/u/x",
      logoUrl: "https://cdn.example.com/logo.png",
    });
    expect(html).toContain('src="https://cdn.example.com/logo.png"');
    expect(html).toContain('alt="ASR Main"');
    expect(html).toContain("max-height:40px");
    expect(emailLogoSrc("http://cdn.example.com/logo.png")).toBeNull();
    expect(emailLogoSrc("/relative.png")).toBeNull();
    expect(emailLogoSrc("https://cdn.example.com/logo.png")).toBe("https://cdn.example.com/logo.png");
    expect(renderMarketingFooterHtml({ businessName: "ASR Main", unsubscribeUrl: "https://x.test/u", logoUrl: "http://cdn.example.com/logo.png" })).not.toContain("<img");
  });

  it("puts the unsubscribe URL on its own line in the plain-text footer", () => {
    expect(renderMarketingFooterText({ businessName: "Smile Dental", address: "12 MG Road, Pune", unsubscribeUrl: "https://crm.example.test/u/t" })).toBe(
      "—\nSmile Dental\n12 MG Road, Pune\nDon't want these emails?\nUnsubscribe: https://crm.example.test/u/t",
    );
    expect(footerAddress("12 MG Road\nBengaluru 560001")).toBe("12 MG Road, Bengaluru 560001");
  });

  it("wraps a plain body so the footer is separate and the raw unsubscribe URL is not printed in the HTML body", () => {
    const footer = renderMarketingFooterHtml({ businessName: "Smile Dental", unsubscribeUrl: "https://crm.example.test/u/t" });
    const html = wrapPlainEmailHtml("See you at 5pm.\nVisit https://smile.example.com", { subject: "Your visit", footerHtml: footer });
    expect(html).toContain("See you at 5pm.");
    expect(html).toContain('href="https://smile.example.com"');
    expect(html).toContain("Unsubscribe</a>");
    expect(html).not.toMatch(/Unsubscribe: https:/);
    expect(html).toContain("<title>Your visit</title>");
  });

  it("marketingCompliance adds List-Unsubscribe headers and keeps the URL only in the text footer", () => {
    const c = marketingCompliance("See you at 5pm.", {
      origin: "https://crm.example.test",
      contactId: "00000000-0000-4000-8000-000000000001",
      postalAddress: "12 MG Road\nBengaluru 560001",
      businessName: "Smile Dental",
      logoUrl: "https://cdn.example.com/logo.png",
    });
    expect(c.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(c.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/crm\.example\.test\/api\/unsubscribe\/\S+>$/);
    expect(c.body).toMatch(/See you at 5pm\.\n\n—\nSmile Dental\n12 MG Road, Bengaluru 560001\nDon't want these emails\?\nUnsubscribe: https:\/\/crm\.example\.test\/u\/\S+$/);
    expect(c.footerHtml).toContain('src="https://cdn.example.com/logo.png"');
    expect(c.footerHtml).toContain("Unsubscribe</a>");
    expect(c.footerHtml).not.toMatch(/Unsubscribe: https:/);
    expect(marketingCompliance("x", { origin: null, contactId: "00000000-0000-4000-8000-000000000001", postalAddress: null, businessName: "B" })).toEqual({
      body: "x",
      headers: {},
      footerHtml: undefined,
    });
  });
});
