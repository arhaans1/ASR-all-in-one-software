import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PROPOSAL_TEXT, proposalSample } from "../../../packages/core/test/proposal-sample";

vi.mock("next/font/local", () => ({ default: ({ variable }: { variable: string }) => ({ variable: `font${variable}` }) }));
const { DocumentView } = await import("../src/components/billing-doc/document-view");
const html = (over: Parameters<typeof proposalSample>[0] = {}) => renderToStaticMarkup(createElement(DocumentView, { doc: proposalSample(over) }));
/** One block's HTML, from its opening tag to the next block or the end of the text. */
const part = (h: string, name: string) => h.split("data-document-block=").find((x) => x.startsWith(`"${name}"`))!;

describe("the document page", () => {
  it("draws every visual block", () => {
    const h = html();
    for (const name of ["meta", "steps", "stats", "scope", "cards", "grid", "callout"]) expect(h.split(`data-document-block="${name}"`)).toHaveLength(2);
    expect(part(h, "meta")).toMatch(/<dt>Prepared for<\/dt><dd>.*Dr Ishita Kaul/);
    const steps = part(h, "steps");
    for (const x of ["01", "Meta ads", "04", "High-ticket programme", "EARLY: 1-to-1 sales calls"]) expect(steps).toContain(x);
    expect(steps.match(/data-highlight/g)).toHaveLength(1);
    expect(steps.match(/<svg/g)).toHaveLength(3);
    expect(part(h, "stats")).toMatch(/2x\+<.*ROAS on the low-ticket course<.*Minimum target/);
    expect(part(h, "scope")).toMatch(/01<.*Offer and low-ticket strategy<.*<li>Position your expertise/);
    expect(part(h, "cards")).toMatch(/Stage 1 · New community<.*One-to-one sales calls<.*<li>Used while/);
    expect(part(h, "grid")).toMatch(/<dt>Funnels and pages<\/dt>.*Sales pages, checkout/);
    expect(part(h, "callout")).toMatch(/>14<.*working days to build and launch<.*Monday to Friday only/);
    expect(h).not.toMatch(/:::|###|\{highlight\}/);
  });

  it("editorial: company and city, the date, the title with the client in the accent; the parties by the prices", () => {
    const h = html();
    expect(h).toContain('data-document-style="editorial"');
    expect(h).toMatch(/data-document-city="">Mumbai/);
    expect(h).toContain("10 December 2026");
    expect(h).toMatch(/<h1[^>]*>CAM Funnel Proposal<\/h1>/);
    expect(h).toMatch(/data-document-subtitle="">.*<span>for <\/span><span class="[^"]*figure[^"]*">Dr Ishita Kaul/);
    expect(h.indexOf(">From<")).toBeGreaterThan(h.indexOf('data-document-block="callout"'));
    expect(h).toContain("Investment");
    expect(h).toContain("Arhaan Srivastv");
    expect(h).toContain("data-document-totals");
  });

  it("classic: the kind as the heading, number and dates on the right, the parties first", () => {
    const h = html({ style: "classic", accentColor: "#0f766e" });
    expect(h).toContain('data-document-style="classic"');
    expect(h).toMatch(/<h1[^>]*>Proposal<\/h1>/);
    expect(h.indexOf(">From<")).toBeLessThan(h.indexOf('data-document-block="meta"'));
    expect(h.split('data-document-block="steps"')).toHaveLength(2);
    // Without a style, an invoice is classic and a contract editorial.
    expect(html({ style: undefined, kind: "invoice" })).toContain('data-document-style="classic"');
    expect(html({ style: undefined, kind: "contract" })).toContain('data-document-style="editorial"');
  });

  it("plain text and Markdown read as before, and HTML in a block shows as typed", () => {
    const h = html({ style: "classic", body: "SCOPE\nLine two\n\n## Goal\n\n- one" });
    expect(h).toContain("<p>SCOPE<br/>Line two</p><h2>Goal</h2><ul><li>one</li></ul>".replace("<br/>", "<br />"));
    const x = html({ body: ":::cards\n### <img src=x> | <b>T</b>\n<script>alert(1)</script> [x](javascript:alert(1))\n:::\n\n:::meta\nA: <img src=x onerror=alert(1)>\n:::", subtitle: "<i>for</i>" });
    expect(x).not.toMatch(/<script|<img src=x|<b>T|<i>for|href="javascript/);
  });

  it("shows who it's for by itself when the text has no details of its own", () => {
    expect(html({ body: "Hello" })).toMatch(/data-document-block="meta".*Prepared for.*Prepared by.*PRO-12/);
    expect(html().match(/data-document-block="meta"/g)).toHaveLength(1);
    expect(PROPOSAL_TEXT).toContain(":::meta");
  });
});
