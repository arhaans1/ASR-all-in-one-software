import { readFileSync } from "node:fs";
import { Building2, CalendarPlus, Clock, Mail, MessageSquare, PanelRightOpen, Phone, StickyNote, Tag, User, type LucideIcon } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CARD_ICONS, CardIcon, type CardIconName } from "../src/app/s/[subAccountId]/opportunities/card-icons";

const css = readFileSync(new URL("../src/app/s/[subAccountId]/opportunities/card-icons.module.css", import.meta.url), "utf8");

// Each card icon, its lucide icon and its class in card-icons.module.css.
const LUCIDE: Record<CardIconName, [LucideIcon, string]> = {
  "building-2": [Building2, "building2"],
  "calendar-plus": [CalendarPlus, "calendarPlus"],
  clock: [Clock, "clock"],
  mail: [Mail, "mail"],
  "message-square": [MessageSquare, "messageSquare"],
  "panel-right-open": [PanelRightOpen, "panelRightOpen"],
  phone: [Phone, "phone"],
  "sticky-note": [StickyNote, "stickyNote"],
  tag: [Tag, "tag"],
  user: [User, "user"],
};

/** The mask lucide's icon makes: its shapes, drawn with lucide's stroke, in black (the mask's opaque colour). */
function maskOf(Icon: LucideIcon) {
  const html = renderToStaticMarkup(createElement(Icon));
  const open = html.match(/^<svg[^>]*>/)![0];
  for (const [a, v] of [["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]) {
    expect(open, `lucide's ${a} changed; update the mask header`).toContain(` ${a}="${v}"`);
  }
  const inner = html.slice(open.length, -"</svg>".length).replaceAll("currentColor", "black");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

describe("deal card icons (CSS masks)", () => {
  it("each mask is lucide's own icon", () => {
    expect(Object.keys(LUCIDE).sort()).toEqual(Object.keys(CARD_ICONS).sort());
    for (const [name, [Icon, cls]] of Object.entries(LUCIDE)) {
      expect(css, `${name}: the mask no longer matches lucide's icon`).toContain(`.${cls} {\n  --icon: ${maskOf(Icon)};\n}`);
    }
  });

  it("is painted in the text colour, laid out like Tailwind's <svg> (display: block), sized by its class", () => {
    const rule = css.match(/\.icon \{([^}]*)\}/)![1]!;
    expect(rule).toContain("display: block;");
    expect(rule).toContain("background-color: currentColor;");
    expect(rule).toContain("mask: var(--icon) center / 100% 100% no-repeat;");
    expect(rule).not.toMatch(/width|height/); // the size-3.5 class decides, as it did on the <svg>
  });

  it("renders one empty span, hidden from screen readers like lucide's icons", () => {
    const html = renderToStaticMarkup(createElement(CardIcon, { name: "clock", className: "size-3.5" }));
    expect(html).toMatch(/^<span aria-hidden="true" class="[^"]*size-3\.5[^"]*"><\/span>$/);
  });
});
