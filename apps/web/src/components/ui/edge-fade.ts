"use client";
import { useEffect, type RefObject } from "react";

/**
 * For a row that scrolls sideways with no scrollbar (tab rows): sets `data-fade` to "end", "start" or "both" while
 * there is more to see that way, and globals.css fades that edge out, so a tab off screen is hinted at.
 */
export function useEdgeFade(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 2;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      const v = start && end ? "both" : end ? "end" : start ? "start" : null;
      if (v) el.setAttribute("data-fade", v);
      else el.removeAttribute("data-fade");
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // The row's content too: it gets wider when the font loads or a count arrives, and the row itself doesn't.
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [ref]);
}
