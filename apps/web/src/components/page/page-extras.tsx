"use client";

import { videoEmbed } from "@asr/core/course-video";
import { countdownRedirect, evergreenMinutes, POPUP_HREF, safeHref, timeLeft } from "@asr/core/page-links";
import { hasFormTheme, resolveFormTheme, type PageLook } from "@asr/core/form-theme";
import type { PagePopup } from "@asr/core/page-schema";
import { layerPopupHeader, popupHeaderLines } from "@asr/core/popup-header";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { PlayCircle, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { PublicForm, type PublicFormData } from "../forms/public-form";
import { cn } from "../ui/cn";

/** Opens the page's popup form (no-op when the page has none). */
export const PopupContext = createContext<{ open: () => void; enabled: boolean }>({ open: () => {}, enabled: false });
export const usePopup = () => useContext(PopupContext);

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

/**
 * A page's popup form. Any link to "#popup" opens it: a centred dialog on desktop and a bottom
 * sheet on phones. Radix handles the focus trap, Esc to close, scroll lock and returning focus.
 * Submitting follows the form's own settings (tags, then its redirect, e.g. to the next funnel step).
 */
export function PopupProvider({
  popup,
  form,
  color,
  editing,
  pageLook,
  children,
}: {
  popup: PagePopup | null | undefined;
  form: PublicFormData | undefined;
  color: string;
  editing: boolean;
  /** The page's look, for a form whose theme has "Match page" on. */
  pageLook?: PageLook;
  children: ReactNode;
}) {
  const [open, setOpenState] = useState(false);
  const enabled = Boolean(popup && form) && !editing;
  // Opened from our own buttons (not a Radix trigger), so remember what to give focus back to.
  const returnFocus = useRef<HTMLElement | null>(null);
  const setOpen = (next: boolean) => {
    if (next) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenState(next);
  };

  // Plain links to "#popup" (e.g. inside text) open it too, as does arriving on "…#popup".
  useEffect(() => {
    if (!enabled) return;
    if (window.location.hash === POPUP_HREF) setOpenState(true);
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (a?.getAttribute("href") === POPUP_HREF) {
        e.preventDefault();
        returnFocus.current = a as HTMLElement;
        setOpenState(true);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [enabled]);

  // Opening by itself (docs/FUNNELS.md "Pop-up triggers"): timer, scroll depth or exit intent, as often as set.
  const auto = popup?.autoOpen && popup.autoOpen !== "off" ? popup.autoOpen : null;
  const autoKey = popup?.formId ? `asr_popup_${popup.formId}` : null;
  useEffect(() => {
    if (!enabled || !auto || !autoKey) return;
    const repeat = popup?.autoRepeat ?? "visit";
    try {
      if (localStorage.getItem(`${autoKey}_sent`)) return;
      if (repeat === "visit" && sessionStorage.getItem(autoKey)) return;
      if (repeat === "week" && Date.now() - Number(localStorage.getItem(autoKey) ?? 0) < 7 * 86_400_000) return;
    } catch {
      // Storage blocked (private mode): open it, as for a first visit.
    }
    let done = false;
    const show = () => {
      if (done || document.querySelector("[data-asr-popup-shell]")) return;
      done = true;
      try {
        sessionStorage.setItem(autoKey, "1");
        localStorage.setItem(autoKey, String(Date.now()));
      } catch {}
      setOpen(true);
      cleanup();
    };
    const timer = auto === "delay" ? window.setTimeout(show, (popup?.autoDelay ?? 10) * 1000) : undefined;
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0 || (window.scrollY / max) * 100 >= (popup?.autoScroll ?? 50)) show();
    };
    const onLeave = (e: MouseEvent) => {
      if (!e.relatedTarget && e.clientY <= 0) show();
    };
    if (auto === "scroll") window.addEventListener("scroll", onScroll, { passive: true });
    if (auto === "exit") document.documentElement.addEventListener("mouseout", onLeave);
    function cleanup() {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      document.documentElement.removeEventListener("mouseout", onLeave);
    }
    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, auto, autoKey, popup?.autoDelay, popup?.autoScroll, popup?.autoRepeat]);
  const sent = () => {
    if (!autoKey) return;
    try {
      localStorage.setItem(`${autoKey}_sent`, "1");
    } catch {}
  };

  // The pop-up takes the form's background and text colour (white with dark text for a form without a theme).
  const primary = form?.settings.primaryColor && /^#[0-9a-f]{6}$/i.test(form.settings.primaryColor) ? form.settings.primaryColor : color;
  const look = form && hasFormTheme(form.settings.theme) ? resolveFormTheme(form.settings.theme, primary, pageLook) : null;
  // The header above the form: the page's popup settings, then the form's own (docs/FORMS.md "Pop-up header").
  const header = popupHeaderLines(
    layerPopupHeader(
      popup ? { title: popup.heading, image: popup.image, kicker: popup.kicker, price: popup.price, offer: popup.offer } : null,
      form?.settings.popup,
    ),
  );
  const fitRef = useFitImage(Boolean(header?.image));
  const shell = look ? { backgroundColor: look.background === "transparent" ? (look.dark ? "#0b0b10" : "#ffffff") : look.background, color: look.text } : undefined;

  return (
    <PopupContext.Provider value={{ open: () => setOpen(true), enabled }}>
      {children}
      {enabled ? (
        <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] animate-in" />
            <DialogPrimitive.Content
              ref={fitRef}
              aria-describedby={popup!.subheading ? "popup-sub" : undefined}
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
                "sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[90vh] sm:w-[calc(100vw-2rem)] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7",
              )}
            >
              <div aria-hidden className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-current/15 sm:hidden" />
              <DialogPrimitive.Close aria-label="Close" className="absolute top-3 right-3 rounded-full p-2 opacity-60 hover:bg-current/10 hover:opacity-100">
                <X className="size-5" />
              </DialogPrimitive.Close>
              {header ? (
                <div data-asr-popup-header="" className="text-center">
                  <DialogPrimitive.Title className={cn("px-8 text-xl leading-tight font-bold tracking-tight sm:text-2xl", !header.title && "sr-only")}>{header.title || "Your details"}</DialogPrimitive.Title>
                  {header.image ? (
                    // eslint-disable-next-line @next/next/no-img-element -- any https image (the bundle or collage), sized to fit
                    <img data-asr-popup-image="" src={header.image} alt={header.title ?? ""} className="mx-auto mt-2 block h-auto w-auto max-w-full bg-transparent object-contain" style={{ maxHeight: 220 }} />
                  ) : null}
                  {header.kicker ? <p className="mt-2 text-[13px] tracking-[0.06em] uppercase opacity-75">{header.kicker}</p> : null}
                  {header.offer ? <p className="mt-0.5 text-lg leading-snug font-bold">{header.offer}</p> : null}
                  {popup!.subheading ? (
                    <DialogPrimitive.Description id="popup-sub" className="mt-1 text-sm opacity-70">
                      {popup!.subheading}
                    </DialogPrimitive.Description>
                  ) : null}
                </div>
              ) : (
                <>
                  <DialogPrimitive.Title className="pr-8 text-xl font-bold tracking-tight">Your details</DialogPrimitive.Title>
                  {popup!.subheading ? (
                    <DialogPrimitive.Description id="popup-sub" className="mt-1 text-sm opacity-70">
                      {popup!.subheading}
                    </DialogPrimitive.Description>
                  ) : null}
                </>
              )}
              <div className={header ? "mt-4" : "mt-5"}>
                <PublicForm form={form!} color={color} theme={look} onSuccess={sent} />
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      ) : null}
    </PopupContext.Provider>
  );
}

/**
 * A video (unlisted YouTube works) in a clean frame. The optional button appears once the video
 * has played N seconds (YouTube reports its time to the page), or after N seconds on the page for
 * other players.
 */
export function VideoBlock({ url, editing, delay, children }: { url: string; editing: boolean; delay: number; children: (visible: boolean) => ReactNode }) {
  const embed = videoEmbed(url);
  const frame = useRef<HTMLIFrameElement>(null);
  const wait = Math.max(0, Math.min(36_000, Math.floor(delay) || 0));
  const [shown, setShown] = useState(wait === 0);
  const youtube = embed?.kind === "iframe" && embed.provider === "YouTube";

  useEffect(() => {
    if (editing || shown || !embed) return;
    if (!youtube) {
      const t = setTimeout(() => setShown(true), wait * 1000);
      return () => clearTimeout(t);
    }
    // YouTube's player posts its current time once we say we're listening.
    const listen = () => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: "asr-video" }), "*");
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || typeof e.data !== "string") return;
      try {
        const d = JSON.parse(e.data) as { event?: string; info?: { currentTime?: number } };
        if (d.event === "infoDelivery" && (d.info?.currentTime ?? 0) >= wait) setShown(true);
      } catch {
        /* not the player's message */
      }
    };
    window.addEventListener("message", onMessage);
    const el = frame.current;
    el?.addEventListener("load", listen);
    const again = setInterval(listen, 3000); // in case the first one was too early
    return () => {
      window.removeEventListener("message", onMessage);
      el?.removeEventListener("load", listen);
      clearInterval(again);
    };
  }, [editing, shown, embed, youtube, wait]);

  let player: ReactNode;
  if (!embed) {
    player = editing ? (
      <div className="flex aspect-video w-full items-center justify-center rounded-2xl border-2 border-dashed border-current/20 bg-current/5 text-sm opacity-60">
        <PlayCircle className="mr-2 size-5" /> Add a YouTube (unlisted is fine), Vimeo or Loom link in section settings
      </div>
    ) : null;
  } else if (embed.kind === "iframe") {
    const src = youtube ? `${embed.src}&modestbranding=1&playsinline=1&enablejsapi=1` : embed.src;
    player = (
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-xl ring-1 ring-current/10">
        <iframe
          ref={frame}
          src={src}
          title="Video"
          className={cn("absolute inset-0 size-full", editing && "pointer-events-none")}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    );
  } else if (embed.kind === "video") {
    player = <video src={embed.src} controls playsInline className="aspect-video w-full rounded-2xl bg-black shadow-xl" />;
  } else {
    player = (
      <a href={safeHref(embed.href) ?? "#"} target="_blank" rel="noopener noreferrer" className="flex aspect-video w-full items-center justify-center rounded-2xl bg-black text-white">
        <PlayCircle className="mr-2 size-6" /> Watch the video
      </a>
    );
  }
  return (
    <>
      {player}
      {children(shown || editing)}
    </>
  );
}

/**
 * The time a countdown counts to, and the clock (null until the browser takes over: rendered on the server without
 * seconds ticking). An evergreen countdown ("evergreen:90") ends that long after the visitor's first visit, kept in
 * their browser per page and section; in the editor it starts afresh each time.
 */
function useCountdown(endsAt: string, storageKey: string, editing: boolean): { now: number | null; end: string } {
  const [now, setNow] = useState<number | null>(null);
  const [start, setStart] = useState<number | null>(null);
  const minutes = evergreenMinutes(endsAt);
  useEffect(() => {
    const t0 = Date.now();
    if (minutes !== null) {
      let first = t0;
      if (!editing) {
        const key = `asr_cd_${window.location.pathname}_${storageKey}`;
        try {
          const saved = Number(window.localStorage.getItem(key));
          if (saved > 0 && saved <= t0) first = saved;
          else window.localStorage.setItem(key, String(t0));
        } catch {
          // Storage blocked: the timer starts on each visit.
        }
      }
      setStart(first);
    }
    setNow(t0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [minutes, editing, storageKey]);
  if (minutes === null) return { now, end: endsAt };
  return { now, end: new Date((start ?? Date.now()) + minutes * 60_000).toISOString() };
}

/** The announcement bar's timer on one line ("2d 04h 12m 09s"); hidden once the time has passed. */
export function InlineCountdown({ endsAt, editing, storageKey }: { endsAt: string; editing: boolean; storageKey: string }) {
  const { now, end } = useCountdown(endsAt, storageKey, editing);
  if (!endsAt.trim()) return null;
  if (endsAt.includes("{{")) return editing ? <span className="text-xs opacity-70">(countdown on the live page)</span> : null;
  const left = timeLeft(end, now ?? Date.parse(end) - 1);
  if (!left || (left.done && now !== null)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <span role="timer" aria-live="off" className="rounded-md bg-black/15 px-2 py-0.5 font-mono text-sm font-bold tabular-nums" suppressHydrationWarning data-bar-timer>
      {now === null ? "--" : `${left.days ? `${left.days}d ` : ""}${pad(left.hours)}h ${pad(left.minutes)}m ${pad(left.seconds)}s`}
    </span>
  );
}

/**
 * Counts down to a date-time (or for a set time from the visitor's first visit). When the time is up (docs/FUNNELS.md
 * "Countdown: when time is up") it shows the "time's up" text, tells the section to hide (onExpire "hide"), or sends the
 * visitor to another page (onExpire "redirect"). The editor always shows the text, with a note for the other two.
 */
export function Countdown({
  endsAt,
  expiredText,
  editing,
  storageKey,
  onExpire = "text",
  expireHref,
  onDone,
}: {
  endsAt: string;
  expiredText: string;
  editing: boolean;
  storageKey: string;
  onExpire?: "text" | "hide" | "redirect";
  expireHref?: string;
  onDone?: () => void;
}) {
  const { now, end } = useCountdown(endsAt, storageKey, editing);
  const left = endsAt.includes("{{") ? null : timeLeft(end, now ?? Date.parse(end) - 1);
  const over = !!left?.done && now !== null;
  const target = onExpire === "redirect" ? countdownRedirect(expireHref) : null;
  useEffect(() => {
    if (!over || editing) return;
    if (target) window.location.assign(target);
    else if (onExpire === "hide") onDone?.();
  }, [over, editing, target, onExpire, onDone]);
  if (editing && endsAt.includes("{{")) return <p className="text-sm opacity-60">Counts down to {endsAt.replace(/[{}]/g, "").trim()} (filled in on the live page).</p>;
  if (!left) {
    return editing ? <p className="text-sm opacity-60">Set the end date and time in section settings.</p> : null;
  }
  if (over) {
    if (!editing && (target || onExpire === "hide")) return null;
    return (
      <>
        <p className="text-xl font-semibold">{expiredText}</p>
        {editing && onExpire !== "text" ? (
          <p className="mt-2 text-xs opacity-60">
            {onExpire === "hide" ? "On the live page this section disappears now." : target ? `On the live page visitors go to ${target} now.` : "Add the page to go to in section settings."}
          </p>
        ) : null}
      </>
    );
  }
  const parts: [number, string][] = [
    [left.days, "Days"],
    [left.hours, "Hours"],
    [left.minutes, "Minutes"],
    [left.seconds, "Seconds"],
  ];
  return (
    <div className="flex justify-center gap-3 sm:gap-4" role="timer" aria-live="off">
      {parts.map(([n, label]) => (
        <div key={label} className="w-[4.5rem] rounded-2xl bg-current/[0.05] px-2 py-3 ring-1 ring-current/10 sm:w-24 sm:py-4">
          <p className="text-3xl font-extrabold tabular-nums sm:text-4xl" suppressHydrationWarning>
            {now === null ? "--" : String(n).padStart(2, "0")}
          </p>
          <p className="mt-1 text-[11px] font-medium tracking-wide uppercase opacity-60">{label}</p>
        </div>
      ))}
    </div>
  );
}
