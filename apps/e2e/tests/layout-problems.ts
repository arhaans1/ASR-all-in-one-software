import type { Page } from "@playwright/test";

/**
 * What looks broken on the open page (runs in the browser): the page scrolling sideways, a table or its cells cut off,
 * text squeezed to about a word per line, a badge or button cut by its card, and a button on top of other text.
 */
export async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) out.push(`the page is ${document.documentElement.scrollWidth}px wide`);
    const root = document.querySelector("main") ?? document.body;
    const name = (el: Element) => `<${el.tagName.toLowerCase()}> "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50)}"`;
    const seen = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.opacity !== "0" && !el.closest(".sr-only,[aria-hidden=true],[hidden]") && !(el.closest("thead") && getComputedStyle(el.closest("thead")!).clipPath !== "none");
    };
    /** The part of an element that its scrolling or clipping parents let through; `cut`: a parent that can't scroll hides some of it. */
    const visible = (el: Element) => {
      let { left, right, top, bottom } = el.getBoundingClientRect();
      const full = right - left;
      let cut: Element | null = null;
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX === "visible" && s.overflowY === "visible") continue;
        const r = p.getBoundingClientRect();
        if (s.overflowX !== "visible" && (right > r.right + 1.5 || left < r.left - 1.5)) {
          if (/hidden|clip/.test(s.overflowX) && !cut) cut = p;
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
        if (s.overflowY !== "visible") [top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)];
      }
      return { left, right, top, bottom, cut: cut && right - left < full - 1.5 };
    };

    for (const t of Array.from(root.querySelectorAll("table"))) {
      if (!seen(t)) continue;
      const wrap = t.parentElement!;
      if (wrap.scrollWidth > wrap.clientWidth + 1) out.push(`table cut off: ${wrap.scrollWidth}px in ${wrap.clientWidth}px (${Array.from(t.querySelectorAll("th")).map((h) => h.textContent!.trim()).join(", ")})`);
    }
    for (const el of Array.from(root.querySelectorAll("p,h1,h2,h3,h4,span,li,td,dd,dt,label,a,button"))) {
      if (!seen(el)) continue;
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(" ").trim();
      const words = own.split(/[\s-]+/).length;
      if (own && !/@|:\/\//.test(own)) {
        // Its own text only: a label's hint inside it is counted by itself.
        const rects = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent!.trim()).flatMap((n) => {
          const range = document.createRange();
          range.selectNodeContents(n);
          return Array.from(range.getClientRects());
        });
        const lines = new Set(rects.map((r) => Math.round(r.top / 4))).size;
        if (lines > words) out.push(`words broken across lines (${lines} lines, ${words} words): ${name(el)}`);
        else if (words >= 4 && lines >= 4 && words / lines < 1.8) out.push(`squeezed (${lines} lines, ${words} words): ${name(el)}`);
      }
    }
    const solid = Array.from(root.querySelectorAll("button,a,input,select,[data-badge],span[class*='rounded-full']")).filter((e) => seen(e) && (e.textContent!.trim() || e.matches("input,select")));
    for (const el of solid) if (!el.closest("[class*=truncate]") && visible(el).cut) out.push(`cut off: ${name(el)}`);
    // A button on top of text that isn't its own.
    const texts: { el: Element; r: DOMRect }[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement!;
      if (!n.textContent!.trim() || !seen(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects())) texts.push({ el, r });
    }
    const floats = (el: Element) => {
      for (let p: Element | null = el; p && p !== root; p = p.parentElement) if (/fixed|sticky|absolute/.test(getComputedStyle(p).position)) return true;
      return false;
    };
    for (const b of solid.filter((e) => e.matches("button,a") && !floats(e))) {
      const v = visible(b);
      if (v.right - v.left < 4 || v.bottom - v.top < 4) continue;
      for (const { el, r } of texts) {
        if (b.contains(el) || el.contains(b) || floats(el)) continue;
        const t = visible(el);
        const w = Math.min(v.right, r.right, t.right) - Math.max(v.left, r.left, t.left);
        const h = Math.min(v.bottom, r.bottom, t.bottom) - Math.max(v.top, r.top, t.top);
        if (w > 3 && h > 5) out.push(`${name(b)} is on top of ${name(el)}`);
      }
    }
    return [...new Set(out)];
  });
}
