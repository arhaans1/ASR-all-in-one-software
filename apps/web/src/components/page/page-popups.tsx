"use client";

import type { PageLook } from "@asr/core/form-theme";
import { MAIN_POPUP_ID, popupIdFromHref, popupStorageKey } from "@asr/core/page-popup-links";
import type { PagePopupEntry } from "@asr/core/page-popups";
import dynamic from "next/dynamic";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { BookingCalendarData } from "../booking/booking-widget";
import type { PublicFormData } from "../forms/public-form";

// The dialog (with the form, its theme and header rules) downloads only on pages that have a pop-up. A closed
// pop-up renders nothing, so it isn't server-rendered: hydration (and so every button on the page) doesn't wait for
// this chunk, which PopupProvider starts downloading as soon as the page is interactive.
const loadPopupDialog = () => import("./popup-dialog");
const PopupDialog = dynamic(() => loadPopupDialog().then((m) => m.PopupDialog), { ssr: false });

type PopupApi = {
  /** Opens a pop-up ("main" when no id: the one plain "#popup" links open). */
  open: (id?: string) => void;
  /** Whether that pop-up can open here. */
  has: (id?: string) => boolean;
  /** The main pop-up can open (older code reads this). */
  enabled: boolean;
};

/** Opens the page's pop-ups (no-op for one the page doesn't have, and in the editor). */
export const PopupContext = createContext<PopupApi>({ open: () => {}, has: () => false, enabled: false });
export const usePopup = () => useContext(PopupContext);

const PREVIEW_EVENT = "asr:popup-preview";

/**
 * The editor's Pop-ups panel: shows a pop-up as it stands (unsaved changes included) over the page in the editor, with
 * sending off. False when there's no editor page to show it on, or its form hasn't loaded yet (save the page first).
 */
export function previewPagePopup(popup: PagePopupEntry): boolean {
  return !window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: popup, cancelable: true }));
}

/**
 * Where a button's "Scroll to…" goes when the page has no element with that id: on builder pages a form, booking
 * calendar or order form placed inside a section (not at the page's top level) has no "#form" / "#booking" /
 * "#checkout" anchor of its own, so find the block by what it shows. Never one inside an open pop-up.
 */
const SCROLL_FALLBACK: Record<string, string> = {
  form: "form[data-form-id], [data-form-id][role=status]",
  booking: "[data-booking-widget]",
  checkout: "#order",
};

export function scrollFallbackTarget(id: string, doc: Document = document): HTMLElement | null {
  const selector = SCROLL_FALLBACK[id];
  if (!selector || doc.getElementById(id)) return null;
  const found = [...doc.querySelectorAll<HTMLElement>(selector)].find((el) => !el.closest("[role=dialog]"));
  // The block's own band (with its heading), not just the form inside it.
  return (found?.closest<HTMLElement>("section") ?? found) || null;
}

const scrollToBlock = (el: HTMLElement) =>
  el.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

type Calendars = Record<string, BookingCalendarData | undefined>;

/**
 * Pop-up numbers (docs/FUNNELS.md "Pop-up numbers"): tells the page's tracker a pop-up opened or converted (its form
 * sent, a call booked). Only published pages' trackers carry the signed page token; elsewhere it does nothing.
 */
function popupBeacon(id: string, event: "open" | "convert") {
  try {
    (window as { asrTracking?: { popup?: (id: string, event: string) => void } }).asrTracking?.popup?.(id, event);
  } catch {
    // Numbers never get in the way of the pop-up.
  }
}

type Checkouts = Record<string, ReactNode>;

/** A pop-up a visitor can open: a form, calendar or order form pop-up whose form, calendar or checkout loaded, or a message pop-up. */
const usable = (p: PagePopupEntry, forms: Record<string, PublicFormData | undefined>, calendars: Calendars, checkouts: Checkouts) =>
  p.formId ? Boolean(forms[p.formId]) : p.calendarId ? Boolean(calendars[p.calendarId]) : p.productId ? Boolean(checkouts[p.productId]) : Boolean(p.message?.heading || p.message?.body);

/**
 * A page's pop-ups (docs/FUNNELS.md "Pop-ups"). "#popup" opens the main one, "#popup:<id>" the others: a dialog on
 * computers (centred, or in a bottom corner) and a sheet from the bottom on phones. Radix handles the focus trap, Esc to
 * close, scroll lock and returning focus. Each can also open by itself (after some seconds, after scrolling, or on exit
 * intent), as often as set; never while another one is open, and never again on a browser that sent its form.
 * Submitting follows the form's own settings (tags, then its redirect, e.g. to the next funnel step).
 */
export function PopupProvider({
  popups,
  forms,
  calendars = {},
  checkouts = {},
  color,
  editing,
  pageLook,
  children,
}: {
  popups: PagePopupEntry[];
  forms: Record<string, PublicFormData | undefined>;
  /** The booking calendars "Book a call" pop-ups show (loadPageCalendars). */
  calendars?: Calendars;
  /** The order forms "Buy now" pop-ups show, by product id (loadPageCheckouts, rendered on the server). */
  checkouts?: Checkouts;
  color: string;
  editing: boolean;
  /** The page's look, for a form whose theme has "Match page" on. */
  pageLook?: PageLook;
  children: ReactNode;
}) {
  const live = editing ? [] : popups.filter((p) => usable(p, forms, calendars, checkouts));
  const ids = live.map((p) => p.id).join(",");
  // The pop-up shown (kept while it closes, so Radix can return focus) and whether it's open.
  const [shownId, setShownId] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const setOpenId = (id: string) => {
    setShownId(id);
    setIsOpen(true);
  };
  // Opened from our own buttons (not a Radix trigger), so remember what to give focus back to.
  const returnFocus = useRef<HTMLElement | null>(null);
  const show = (id: string) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenId(id);
  };
  const has = (id: string = MAIN_POPUP_ID) => live.some((p) => p.id === id);

  // Plain links to "#popup" / "#popup:<id>" (e.g. inside text) open them too, as does arriving on "…#popup".
  useEffect(() => {
    if (!ids) return;
    void loadPopupDialog();
    const known = new Set(ids.split(","));
    const fromHash = popupIdFromHref(window.location.hash);
    if (fromHash && known.has(fromHash)) setOpenId(fromHash);
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      const id = popupIdFromHref(a?.getAttribute("href"));
      if (a && id && known.has(id)) {
        e.preventDefault();
        returnFocus.current = a as HTMLElement;
        setOpenId(id);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [ids]);

  // "Scroll to the form / booking / order form" links whose block has no anchor (scrollFallbackTarget), and arriving
  // on "…#form" for one.
  useEffect(() => {
    if (editing) return;
    // Forms and the calendar load in their own chunk, so look again a moment later.
    const fromHash = window.location.hash.slice(1);
    let found = !fromHash;
    const timers = [0, 800].map((ms) =>
      setTimeout(() => {
        if (found || window.location.hash.slice(1) !== fromHash) return;
        const el = scrollFallbackTarget(fromHash);
        if (el) {
          found = true;
          scrollToBlock(el);
        }
      }, ms),
    );
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const href = (e.target as Element | null)?.closest?.("a[href]")?.getAttribute("href") ?? "";
      if (!/^#[a-z]+$/.test(href)) return;
      const el = scrollFallbackTarget(href.slice(1));
      if (!el) return;
      e.preventDefault();
      history.pushState(null, "", href);
      scrollToBlock(el);
    };
    document.addEventListener("click", onClick);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("click", onClick);
    };
  }, [editing]);

  // Each opening counts once (not again while it stays open).
  useEffect(() => {
    if (isOpen && shownId && !editing) popupBeacon(shownId, "open");
  }, [isOpen, shownId, editing]);

  const sent = (p: PagePopupEntry) => {
    popupBeacon(p.id, "convert");
    try {
      localStorage.setItem(`${popupStorageKey(p)}_sent`, "1");
    } catch {}
  };
  const current = live.find((p) => p.id === shownId) ?? null;

  // In the editor: the Pop-ups panel's Preview (previewPagePopup). Accepted (preventDefault) only when it can show.
  const [previewing, setPreviewing] = useState<PagePopupEntry | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => {
    if (!editing) return;
    const onPreview = (e: Event) => {
      const p = (e as CustomEvent<PagePopupEntry>).detail;
      if (!p || !usable(p, forms, calendars, checkouts)) return;
      e.preventDefault();
      void loadPopupDialog();
      setPreviewing(p);
      setPreviewOpen(true);
    };
    window.addEventListener(PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(PREVIEW_EVENT, onPreview);
  }, [editing, forms, calendars, checkouts]);

  return (
    <PopupContext.Provider value={{ open: (id) => (has(id) ? show(id ?? MAIN_POPUP_ID) : undefined), has, enabled: has(MAIN_POPUP_ID) }}>
      {children}
      {live.map((p) => (p.trigger !== "click" ? <AutoOpen key={p.id} popup={p} onOpen={() => show(p.id)} /> : null))}
      {current ? (
        <PopupDialog
          open={isOpen}
          setOpen={setIsOpen}
          popup={current}
          form={current.formId ? forms[current.formId] : undefined}
          calendar={current.calendarId ? calendars[current.calendarId] : undefined}
          checkout={current.productId ? checkouts[current.productId] : undefined}
          color={color}
          pageLook={pageLook}
          returnFocus={returnFocus}
          onSent={() => sent(current)}
        />
      ) : null}
      {previewing ? (
        <PopupDialog
          open={previewOpen}
          setOpen={setPreviewOpen}
          popup={previewing}
          form={previewing.formId ? forms[previewing.formId] : undefined}
          calendar={previewing.calendarId ? calendars[previewing.calendarId] : undefined}
          checkout={previewing.productId ? checkouts[previewing.productId] : undefined}
          color={color}
          pageLook={pageLook}
          returnFocus={returnFocus}
          onSent={() => {}}
          preview
        />
      ) : null}
    </PopupContext.Provider>
  );
}

/** Opens one pop-up by itself (docs/FUNNELS.md "Pop-up triggers"): timer, scroll depth or exit intent, as often as set. */
function AutoOpen({ popup, onOpen }: { popup: PagePopupEntry; onOpen: () => void }) {
  const opened = useRef(onOpen);
  opened.current = onOpen;
  const key = popupStorageKey(popup);
  const { trigger, frequency, delaySeconds, scrollPercent } = popup;
  useEffect(() => {
    try {
      if (localStorage.getItem(`${key}_sent`)) return;
      if (frequency === "visit" && sessionStorage.getItem(key)) return;
      if (frequency === "week" && Date.now() - Number(localStorage.getItem(key) ?? 0) < 7 * 86_400_000) return;
    } catch {
      // Storage blocked (private mode): open it, as for a first visit.
    }
    let done = false;
    const show = () => {
      if (done || document.querySelector("[data-asr-popup-shell], [data-asr-overlay]")) return;
      done = true;
      try {
        sessionStorage.setItem(key, "1");
        localStorage.setItem(key, String(Date.now()));
      } catch {}
      opened.current();
      cleanup();
    };
    const timer = trigger === "delay" ? window.setTimeout(show, (delaySeconds ?? 10) * 1000) : undefined;
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0 || (window.scrollY / max) * 100 >= (scrollPercent ?? 50)) show();
    };
    const onLeave = (e: MouseEvent) => {
      if (!e.relatedTarget && e.clientY <= 0) show();
    };
    if (trigger === "scroll") window.addEventListener("scroll", onScroll, { passive: true });
    if (trigger === "exit") document.documentElement.addEventListener("mouseout", onLeave);
    function cleanup() {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      document.documentElement.removeEventListener("mouseout", onLeave);
    }
    return cleanup;
  }, [key, trigger, frequency, delaySeconds, scrollPercent]);
  return null;
}
