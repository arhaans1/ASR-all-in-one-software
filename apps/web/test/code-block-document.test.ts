import { describe, expect, it } from "vitest";
import { codeDocument } from "@/components/page/code-block";

// docs/CUSTOM-PAGES.md "Custom code sections": the frame fits its content on every screen size (the resize itself is
// checked in a browser by apps/e2e/tests/274-code-block-resize.spec.ts).
describe("custom code frame document", () => {
  const opts = { origin: "https://app.test", tracking: null, live: false };

  it("makes html and body hug the content after the code's own CSS, with no inner scrollbar", () => {
    const doc = codeDocument("<style>html,body{height:100%}</style><p>Hi</p>", opts);
    const fit = doc.indexOf("<style data-asr-fit>");
    expect(fit).toBeGreaterThan(doc.indexOf("<p>Hi</p>"));
    expect(doc).toContain("html,body{height:auto!important;min-height:0!important;max-height:none!important}");
    expect(doc).toContain("html{overflow-x:auto;overflow-y:hidden}");
  });

  it("measures again on resizes, orientation changes, fonts, images and content changes", () => {
    const doc = codeDocument("<p>Hi</p>", opts);
    for (const hook of ["ResizeObserver", "addEventListener('resize'", "'orientationchange'", "MutationObserver", "D.fonts.ready", "D.addEventListener('load',t,true)", "asr:code:height"]) expect(doc).toContain(hook);
  });

  it("counts vh-sized elements only as tall as their content when the code uses vh", () => {
    expect(codeDocument("<div style='min-height:100vh'>x</div>", opts)).toContain("})(1);</script>");
    expect(codeDocument("<div style='min-height:60dvh'>x</div>", opts)).toContain("})(1);</script>");
    expect(codeDocument("<p>Hi</p>", opts)).toContain("})(0);</script>");
  });
});
