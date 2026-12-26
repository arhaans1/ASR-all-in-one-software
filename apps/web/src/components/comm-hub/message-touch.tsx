"use client";

import { Reply } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ContextMenu, type MenuPoint } from "@/components/ui/overlay";

/** How long a finger rests before the menu opens, how far it may wander meanwhile, and how far right a swipe replies. */
const HOLD_MS = 375;
const WANDER_PX = 10;
const SWIPE_PX = 56;
const SWIPE_MAX_PX = 76;

/** Room the menu needs, so it opens under the message (or over it) and leaves it in sight. */
const MENU_PX = 380;
/** Where the menu opens: right under the bubble, over it near the bottom of the screen, else at the finger. */
function beside(bubble: Element | null | undefined, finger: MenuPoint): MenuPoint {
  const r = bubble?.getBoundingClientRect();
  if (!r) return finger;
  if (r.bottom + MENU_PX < window.innerHeight) return { x: r.left, y: r.bottom + 4 };
  return r.top > MENU_PX ? { x: r.left, y: r.top - 8 } : finger;
}

/**
 * A message on a touch screen (docs/COMM-HUB.md "On a phone"): press and hold opens its emojis and actions, and a swipe
 * to the right quotes it. Up and down stay the browser's own scrolling (`touch-action: pan-y`, and a scroll cancels
 * both). The mouse is left alone: there it's the buttons beside the message, and the browser's own right-click menu.
 */
export function useMessageTouch({ onHold, onSwipe }: { onHold: ((at: MenuPoint) => void) | null; onSwipe: (() => void) | null }) {
  const slide = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLSpanElement>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ id: number; x: number; y: number; swiping: boolean; dx: number } | null>(null);
  const touched = useRef(0); // the last touch, so its long-press contextmenu isn't mistaken for a right-click
  const held = useRef(false); // the menu just opened: the finger coming up isn't a tap on the link under it

  const stopHold = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = null;
  };
  const place = (dx: number, back: boolean) => {
    const el = slide.current;
    if (!el) return;
    el.style.transition = back ? "transform 180ms ease-out" : "none";
    el.style.transform = dx ? `translateX(${dx}px)` : "";
    if (arrow.current) {
      const far = Math.min(1, dx / SWIPE_PX);
      arrow.current.style.transition = back ? "opacity 180ms ease-out" : "none";
      arrow.current.style.opacity = String(far);
      arrow.current.style.transform = `translateY(-50%) scale(${0.6 + 0.4 * far})`;
    }
  };
  useEffect(() => stopHold, []);
  const end = (reply: boolean) => {
    stopHold();
    const s = start.current;
    start.current = null;
    if (!s?.swiping) return;
    place(0, true);
    if (reply && s.dx >= SWIPE_PX) onSwipe?.();
  };

  const handlers = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.pointerType === "mouse") return;
      touched.current = Date.now();
      held.current = false;
      // A second finger, or something with a touch of its own (a text box, a voice note, an open menu's portal).
      if (!e.isPrimary || !(e.target instanceof Element) || !e.currentTarget.contains(e.target) || e.target.closest("textarea, input, audio, form")) return end(false);
      const at = { x: e.clientX, y: e.clientY };
      start.current = { id: e.pointerId, ...at, swiping: false, dx: 0 };
      stopHold();
      if (!onHold) return;
      hold.current = setTimeout(() => {
        hold.current = null;
        start.current = null;
        held.current = true;
        window.getSelection()?.removeAllRanges();
        navigator.vibrate?.(12);
        onHold(beside(slide.current?.querySelector("[data-comm-bubble]"), at));
      }, HOLD_MS);
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const s = start.current;
      if (!s || e.pointerId !== s.id) return;
      const [dx, dy] = [e.clientX - s.x, e.clientY - s.y];
      if (Math.hypot(dx, dy) > WANDER_PX) stopHold();
      if (!s.swiping) {
        if (Math.abs(dy) > WANDER_PX && Math.abs(dy) >= Math.abs(dx)) return end(false);
        if (!onSwipe || dx < WANDER_PX || dx < Math.abs(dy) * 1.5) return;
        s.swiping = true;
      }
      const was = s.dx;
      s.dx = Math.max(0, Math.min(SWIPE_MAX_PX, dx - WANDER_PX));
      if (was < SWIPE_PX && s.dx >= SWIPE_PX) navigator.vibrate?.(8);
      place(s.dx, false);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void (e.pointerId === start.current?.id && end(true)),
    onPointerCancel: () => end(false),
    /** Touch only: the system's own long-press menu (copy a link, save a picture). A mouse's right-click is untouched. */
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      if (Date.now() - touched.current < 1_500 && e.target instanceof Node && e.currentTarget.contains(e.target)) e.preventDefault();
    },
    onClickCapture: (e: ReactMouseEvent<HTMLElement>) => {
      if (!held.current || !(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
  return { slide, arrow, handlers };
}

/** The curved arrow that fades in at the left as a message is swiped. */
export function SwipeArrow({ ref }: { ref: React.Ref<HTMLSpanElement> }) {
  return (
    <span ref={ref} aria-hidden data-swipe-arrow className="pointer-events-none absolute top-1/2 left-1 grid size-8 -translate-y-1/2 place-items-center rounded-full bg-surface-muted text-ink opacity-0">
      <Reply className="size-4" />
    </span>
  );
}

/** The menu a long press opens: the page dims, and a tap beside it only closes it. */
export function TouchMenu({ at, onClose, children }: { at: MenuPoint | null; onClose: () => void; children: ReactNode }) {
  // Not in the first moment: the finger that opened it is still coming up.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!at) return setReady(false);
    const t = setTimeout(() => setReady(true), 250);
    return () => clearTimeout(t);
  }, [at]);
  if (!at) return null;
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30 animate-in" data-touch-backdrop onClick={() => ready && onClose()} />
      <ContextMenu at={at} onClose={onClose} label="Message actions" className="w-72 max-w-[calc(100vw-1rem)] touch-manipulation select-none [&_[role=menuitem]]:min-h-10">
        {children}
      </ContextMenu>
    </>
  );
}
