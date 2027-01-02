"use client";

import { newTabProps, usePageHost } from "./link-target";
import { fontStack, hasFormTheme, resolveFormTheme, type PageLook } from "@asr/core/form-theme";
import { safeHref } from "@asr/core/page-links";
import type { PagePopupEntry } from "@asr/core/page-popups";
import { layerPopupHeader, popupHeaderLines } from "@asr/core/popup-header";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { GATEWAY_WINDOW_EVENT } from "@/lib/checkout-popup";
import { popupOpened } from "@/lib/popup-back";
import type { BookingCalendarData } from "../booking/booking-widget";
import { PublicForm, type PublicFormData } from "../forms/public-form";
import { cn } from "../ui/cn";

// "Book a call" pop-ups: the booking widget's own chunk (shared with booking sections), only when one opens.
const BookingWidget = dynamic(() => import("../booking/booking-widget").then((m) => m.BookingWidget));

/**
 * Shrinks the pop-up header's image so the whole pop-up fits the screen without scrolling (as far as an image of at
 * least 48px allows); forms.js does the same for pop-ups on other sites.
 */
function useFitImage(active: boolean) {
  const cleanup = useRef<(() => void) | undefined>(undefined);
  return useCallback(
    (el: HTMLElement | null) => {
      cleanup.current?.();
      cleanup.current = undefined;
      if (!el || !active) return;
      const run = () => {
        const img = el.querySelector<HTMLImageElement>("img[data-asr-popup-image]");
        if (!img) return;
        img.style.maxHeight = "220px";
        const max = parseFloat(getComputedStyle(el).maxHeight) || window.innerHeight;
        const room = max - (el.scrollHeight - img.offsetHeight);
        img.style.maxHeight = `${Math.max(48, Math.min(220, Math.floor(room)))}px`;
      };
      const ro = new ResizeObserver(run);
      for (const c of Array.from(el.children)) ro.observe(c);
      const img = el.querySelector("img[data-asr-popup-image]");
      img?.addEventListener("load", run);
      window.addEventListener("resize", run);
      run();
      cleanup.current = () => {
        ro.disconnect();
        img?.removeEventListener("load", run);
        window.removeEventListener("resize", run);
      };
    },
    [active],
  );
}

/** Width on computers (phones always get the full-width sheet). A calendar needs more room: medium or large. */
const SIZE = { sm: "sm:max-w-sm", md: "sm:max-w-md", lg: "sm:max-w-2xl" } as const;
const CALENDAR_SIZE = { sm: "sm:max-w-2xl", md: "sm:max-w-2xl", lg: "sm:max-w-4xl" } as const;
/** An order form (its own card of at most 28rem) needs a little more than a form. */
const CHECKOUT_SIZE = { sm: "sm:max-w-md", md: "sm:max-w-lg", lg: "sm:max-w-xl" } as const;
/** Where it sits on computers: centred, or in a bottom corner without a dark backdrop. */
const POSITION = {
  center: "sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2",
  bottom_right: "sm:inset-x-auto sm:top-auto sm:right-5 sm:bottom-5 sm:left-auto",
  bottom_left: "sm:inset-x-auto sm:top-auto sm:right-auto sm:bottom-5 sm:left-5",
} as const;

/**
 * The pop-up itself (PopupProvider in page-popups.tsx opens it); its own chunk so pages without one don't load forms.
 * A form pop-up shows its header and the form; a calendar pop-up its header and the booking calendar; an order form
 * pop-up its header and the product's checkout; a message pop-up (none of those) its heading, text, image and button.
 */
export function PopupDialog({
  open,
  setOpen,
  popup,
  form,
  calendar,
  checkout,
  color,
  pageLook,
  returnFocus,
  onSent,
  preview = false,
}: {
  open: boolean;
  setOpen: (next: boolean) => void;
  popup: Pick<PagePopupEntry, "heading" | "subheading" | "image" | "kicker" | "price" | "offer"> & Partial<Pick<PagePopupEntry, "name" | "size" | "position" | "message">>;
  form: PublicFormData | undefined;
  /** A "Book a call" pop-up's calendar (when it shows one instead of a form). */
  calendar?: BookingCalendarData;
  /** A "Buy now" pop-up's order form: the product's checkout, rendered on the server (lib/page-checkouts.tsx). */
  checkout?: ReactNode;
  color: string;
  pageLook?: PageLook;
  returnFocus: RefObject<HTMLElement | null>;
  onSent: () => void;
  /** The editor's preview: the form doesn't send, the order form can't be used and links don't leave the editor. */
  preview?: boolean;
}) {
  // The pop-up takes the form's background and text colour (white with dark text for a form without a theme).
  const primary = form?.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : color;
  const look = form && hasFormTheme(form.settings.theme) ? resolveFormTheme(form.settings.theme, primary, pageLook) : null;
  // The header above the form: the page's popup settings, then the form's own (docs/FORMS.md "Pop-up header").
  const header = popupHeaderLines(
    layerPopupHeader(
      { title: popup.heading, image: popup.image, kicker: popup.kicker, price: popup.price, offer: popup.offer },
      form?.settings.popup,
    ),
  );
  const message = !form && !calendar && !checkout ? (popup.message ?? null) : null;
  const corner = popup.position === "bottom_right" || popup.position === "bottom_left";
  const fitRef = useFitImage(Boolean(header?.image));
  const shell = look
    ? { backgroundColor: look.background === "transparent" ? (look.dark ? "#0b0b10" : "#ffffff") : look.background, color: look.text, ...(look.radius !== null ? ({ "--popup-r": `${Math.min(32, look.radius + 8)}px` } as Record<string, string>) : {}) }
    : undefined;
  // The title in the form theme's heading font (docs/FORMS.md "Design").
  const titleFont = look?.headingFont ? { fontFamily: fontStack(look.headingFont) } : undefined;

  // While a gateway's payment window is open over the order form, this pop-up lets go of the keyboard, clicks and scrolling
  // (they belong to that window) but stays on the page with everything the buyer filled in.
  const [paying, setPaying] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setPaying((e as CustomEvent<{ open?: boolean }>).detail?.open === true);
    window.addEventListener(GATEWAY_WINDOW_EVENT, on);
    return () => window.removeEventListener(GATEWAY_WINDOW_EVENT, on);
  }, []);
  const held = open && paying;

  // The phone's Back closes the pop-up instead of leaving the page (docs/FUNNELS.md "Back closes the pop-up").
  const close = useRef(setOpen);
  close.current = setOpen;
  useLayoutEffect(() => (open && !preview ? popupOpened(() => close.current(false)) : undefined), [open, preview]);

  return (
    <DialogPrimitive.Root open={open && !paying} onOpenChange={(next) => (held ? undefined : setOpen(next))}>
      <DialogPrimitive.Portal forceMount={held || undefined}>
        {held ? <div className="fixed inset-0 z-[60] bg-black/50" /> : null}
        <DialogPrimitive.Overlay className={cn("fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] animate-in", corner && "sm:bg-transparent sm:backdrop-blur-none")} />
        <DialogPrimitive.Content
          ref={fitRef}
          forceMount={held || undefined}
          data-own-scrollbars=""
          aria-describedby={popup.subheading ? "popup-sub" : undefined}
          onOpenAutoFocus={(e) => {
            // Desktop: straight into the first field. Phones: don't pop the keyboard over the sheet.
            if (!window.matchMedia("(min-width: 640px)").matches) return;
            const first = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>("form input:not([type=hidden]):not([tabindex='-1']), form select");
            if (first) {
              e.preventDefault();
              first.focus();
            }
          }}
          onCloseAutoFocus={(e) => {
            if (returnFocus.current?.isConnected) {
              e.preventDefault();
              returnFocus.current.focus();
            }
          }}
          style={shell}
          data-asr-popup-shell=""
          className={cn(
            "fixed z-[61] overflow-y-auto bg-white text-[#0b0b10] shadow-2xl outline-none",
            // Phones: a bottom sheet. Desktop: a centred dialog.
            "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-3xl px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] animate-slide-up",
            "sm:max-h-[90vh] sm:w-[calc(100vw-2rem)] sm:rounded-[var(--popup-r,1.5rem)] sm:p-7",
            (calendar ? CALENDAR_SIZE : checkout ? CHECKOUT_SIZE : SIZE)[popup.size ?? "md"],
            POSITION[popup.position ?? "center"],
          )}
        >
          <div aria-hidden className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-current/15 sm:hidden" />
          {preview ? <p className="mb-2 text-center text-[11px] font-medium tracking-wide uppercase opacity-60" data-popup-preview="">Preview · sending is off</p> : null}
          <DialogPrimitive.Close aria-label="Close" className="absolute top-3 right-3 rounded-full p-2 opacity-60 hover:bg-current/10 hover:opacity-100">
            <X className="size-5" />
          </DialogPrimitive.Close>
          {header ? (
            <div data-asr-popup-header="" className="text-center">
              <DialogPrimitive.Title style={titleFont} className={cn("px-8 text-xl leading-tight font-bold tracking-tight sm:text-2xl", !header.title && "sr-only")}>{header.title || "Your details"}</DialogPrimitive.Title>
              {header.image ? (
                // eslint-disable-next-line @next/next/no-img-element -- any https image (the bundle or collage), sized to fit
                <img data-asr-popup-image="" src={header.image} alt={header.title ?? ""} className="mx-auto mt-2 block h-auto w-auto max-w-full bg-transparent object-contain" style={{ maxHeight: 220 }} />
              ) : null}
              {header.kicker ? <p className="mt-2 text-[13px] tracking-[0.06em] uppercase opacity-75">{header.kicker}</p> : null}
              {header.offer ? <p className="mt-0.5 text-lg leading-snug font-bold">{header.offer}</p> : null}
              {popup.subheading ? (
                <DialogPrimitive.Description id="popup-sub" className="mt-1 text-sm opacity-70">
                  {popup.subheading}
                </DialogPrimitive.Description>
              ) : null}
            </div>
          ) : (
            <>
              <DialogPrimitive.Title style={titleFont} className={cn("pr-8 text-xl font-bold tracking-tight", (calendar || checkout) && "sr-only")}>
                {message?.heading || (form ? "Your details" : calendar ? calendar.name : checkout ? popup.name || "Order form" : "")}
              </DialogPrimitive.Title>
              {popup.subheading ? (
                <DialogPrimitive.Description id="popup-sub" className="mt-1 text-sm opacity-70">
                  {popup.subheading}
                </DialogPrimitive.Description>
              ) : null}
            </>
          )}
          {form ? (
            <div className={header ? "mt-4" : "mt-5"}>
              <PublicForm form={form} color={color} theme={look} onSuccess={onSent} preview={preview} />
            </div>
          ) : calendar ? (
            <div className={header ? "mt-4" : "mt-2"}>
              <BookingWidget calendar={calendar} color={color} preview={preview} surface="#ffffff" onBooked={onSent} />
            </div>
          ) : checkout ? (
            // The checkout's card sits on the pop-up itself: no second shadow or ring.
            <div data-popup-checkout="" className={cn(header ? "mt-4" : "mt-2", "[&_[data-checkout-panel]]:p-0 [&_[data-checkout-panel]]:shadow-none [&_[data-checkout-panel]]:ring-0")}>
              {preview ? (
                <div inert className="pointer-events-none select-none">
                  {checkout}
                </div>
              ) : (
                checkout
              )}
            </div>
          ) : message ? (
            <PopupMessageBody message={message} color={color} titled={Boolean(header)} preview={preview} />
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** A pop-up without a form: its text, image and button. */
function PopupMessageBody({ message, color, titled, preview }: { message: NonNullable<PagePopupEntry["message"]>; color: string; titled: boolean; preview?: boolean }) {
  const href = safeHref(message.ctaHref ?? null);
  const host = usePageHost();
  return (
    <div className={cn("space-y-4", titled ? "mt-3 text-center" : "mt-3")}>
      {message.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- any https image, sized to fit
        <img src={message.imageUrl} alt="" className="mx-auto block h-auto max-h-56 w-auto max-w-full rounded-xl object-contain" />
      ) : null}
      {message.body ? <p className="text-sm leading-relaxed whitespace-pre-line opacity-80">{message.body}</p> : null}
      {message.ctaLabel && href ? (
        <a
          href={href}
          onClick={preview ? (e) => e.preventDefault() : undefined}
          {...newTabProps(href, host)}
          style={{ backgroundColor: color, color: "#fff" }}
          className="inline-flex w-full items-center justify-center rounded-full px-6 py-3 text-sm font-semibold shadow-lg"
        >
          {message.ctaLabel}
        </a>
      ) : null}
    </div>
  );
}
