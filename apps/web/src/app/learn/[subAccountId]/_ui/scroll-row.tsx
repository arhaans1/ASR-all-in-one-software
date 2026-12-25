"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const FADE = 28;
const NUDGE = 36;
/** localStorage: rows that already showed their one-time nudge on this device. */
const NUDGED = "asr-portal-swipe-nudged";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function nudgedRows(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(NUDGED) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * A row that scrolls sideways on small screens (docs/COURSES.md "Swipe hints"): a soft fade on whichever edge has more,
 * with a small chevron there that scrolls a page, both gone at that end; the current item (aria-current="page") scrolled
 * into view; and, the first time on this device, a small nudge to show it moves (not with reduced motion). With nothing
 * to scroll (desktop) it shows nothing extra.
 */
export function ScrollRow({
  as = "nav",
  label,
  className,
  outerClassName = "",
  what,
  children,
}: {
  /** nav (labelled with `label`) or ul (a list under its own heading). */
  as?: "nav" | "ul";
  /** The row's name: the nav's label, the chevrons' "Scroll <label> right", and its key for the one-time nudge. */
  label: string;
  /** The scrolling element's own classes (flex, gap, padding, overflow-x-auto). */
  className: string;
  /** The wrapper's classes, e.g. negative margins and max width. */
  outerClassName?: string;
  /** What the chevrons scroll ("Scroll <what> right"); the label by default. */
  what?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const start = max > 1 && el.scrollLeft > 1;
    const end = max > 1 && el.scrollLeft < max - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (on && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = Math.max(0, on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2);
    }
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    const timers: number[] = [];
    // The one-time nudge: a short slide towards the hidden items and back, once per row on this device.
    const seen = nudgedRows();
    if (el.scrollWidth - el.clientWidth > 1 && el.scrollLeft < el.scrollWidth - el.clientWidth - 1 && !seen.includes(label) && !reducedMotion()) {
      try {
        localStorage.setItem(NUDGED, JSON.stringify([...seen, label]));
      } catch {
        // Private mode: nudge anyway.
      }
      timers.push(window.setTimeout(() => el.scrollBy({ left: NUDGE, behavior: "smooth" }), 700));
      timers.push(window.setTimeout(() => el.scrollBy({ left: -NUDGE, behavior: "smooth" }), 1150));
    }
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [update, label]);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * Math.max(el.clientWidth * 0.8, 80), behavior: reducedMotion() ? "auto" : "smooth" });
  };

  // Fade the edges with a mask, so it works on any background.
  const mask = edges.start && edges.end
    ? `linear-gradient(to right, transparent, #000 ${FADE}px, #000 calc(100% - ${FADE}px), transparent)`
    : edges.end
      ? `linear-gradient(to right, #000 calc(100% - ${FADE}px), transparent)`
      : edges.start
        ? `linear-gradient(to right, transparent, #000 ${FADE}px)`
        : undefined;
  const style = mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined;
  const scrollerClass = `relative ${className}`;
  const setRef = (node: HTMLElement | null) => {
    ref.current = node;
  };

  return (
    <div className={`relative ${outerClassName}`} data-scroll-row={label} data-overflow-start={edges.start ? "true" : undefined} data-overflow-end={edges.end ? "true" : undefined}>
      {as === "ul" ? (
        <ul ref={setRef} className={scrollerClass} style={style}>
          {children}
        </ul>
      ) : (
        <nav ref={setRef} aria-label={label} className={scrollerClass} style={style}>
          {children}
        </nav>
      )}
      {edges.start ? <Chevron side="start" label={what ?? label} onClick={() => page(-1)} /> : null}
      {edges.end ? <Chevron side="end" label={what ?? label} onClick={() => page(1)} /> : null}
    </div>
  );
}

function Chevron({ side, label, onClick }: { side: "start" | "end"; label: string; onClick: () => void }) {
  const Icon = side === "end" ? ChevronRight : ChevronLeft;
  return (
    <button
      type="button"
      tabIndex={-1}
      onClick={onClick}
      aria-label={`Scroll ${label.toLowerCase()} ${side === "end" ? "right" : "left"}`}
      data-scroll-chevron={side}
      className={`absolute top-1/2 z-10 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-[var(--text-soft)] shadow-md ring-1 ring-black/10 hover:text-black ${side === "end" ? "right-1" : "left-1"}`}
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}
