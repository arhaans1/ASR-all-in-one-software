"use client";

import { LayoutGrid } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { COMM_RAIL_READ, type CommRailReadDetail } from "../comm-hub/rail-refresh";
import { IntentLink } from "../intent-link";
import { useNavPending } from "../nav-feedback";
import { cn } from "../ui/cn";
import { hidesBottomTabs, type BottomTab, type TabBadge } from "./bottom-tabs-model";
import { NAV_ICONS, type NavSection } from "./icons";
import { activeNavHref } from "./nav-active";

/** Tailwind's md: from here up there are no bottom tabs. */
const PHONE = "(max-width: 767.98px)";
const POLL_MS = 60_000;
/** The visible height dropping by more than this is a keyboard, not a browser bar. */
const KEYBOARD_PX = 120;
/** Inputs that don't bring up a keyboard. */
const NO_KEYBOARD = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

function takesText(el: EventTarget | null): boolean {
  if (el instanceof HTMLInputElement) return !NO_KEYBOARD.has(el.type) && !el.readOnly;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * Someone is typing: a text box has the focus, and its keyboard hasn't been closed since (Android's back button closes
 * it and leaves the focus).
 */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    let focused = false;
    let full = 0; // the visible height without a keyboard
    let sawKeyboard = false;
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      const keyboard = !!vv && full - vv.height * vv.scale > KEYBOARD_PX;
      if (keyboard) sawKeyboard = true;
      const next = focused && (keyboard || !sawKeyboard);
      if (next) setTyping(true);
      // Back a moment later: tapping "Save" takes the focus first, and the tabs must not slide under that tap.
      else timer = window.setTimeout(() => setTyping(false), 250);
    };
    const onFocus = (e: FocusEvent) => {
      if (!takesText(e.target)) return;
      // From one box straight to the next the keyboard is still up: keep the full height.
      if (!focused && vv) full = Math.max(sawKeyboard ? full : 0, vv.height * vv.scale);
      focused = true;
      update();
    };
    const onBlur = (e: FocusEvent) => {
      if (takesText(e.relatedTarget)) return;
      focused = false;
      sawKeyboard = false;
      update();
    };
    // A page can open with its text box already focused.
    if (takesText(document.activeElement)) {
      focused = true;
      full = vv ? vv.height * vv.scale : 0;
      update();
    }
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    vv?.addEventListener("resize", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
      vv?.removeEventListener("resize", update);
    };
  }, []);
  return typing;
}

type Unread = Partial<Record<TabBadge, number>>;

/**
 * The tabs' unread counts, read only on a phone while the tabs show: after each move, when the app comes back to the
 * front, once a chat was read, and every minute.
 */
function useUnread(scope: string | null, page: string): Unread {
  const [unread, setUnread] = useState<Unread>({});
  useEffect(() => {
    if (!scope) return;
    const phone = window.matchMedia(PHONE);
    const abort = new AbortController();
    const load = async () => {
      if (!phone.matches || document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/nav-unread?${scope}`, { signal: abort.signal, cache: "no-store" });
        if (res.ok) setUnread((await res.json()) as Unread);
      } catch {
        // Offline or moved on: the last counts stay.
      }
    };
    const onRead = (e: Event) => {
      if ((e as CustomEvent<CommRailReadDetail>).detail?.saved) void load();
    };
    void load();
    const every = window.setInterval(load, POLL_MS);
    phone.addEventListener("change", load);
    document.addEventListener("visibilitychange", load);
    window.addEventListener(COMM_RAIL_READ, onRead);
    return () => {
      abort.abort();
      window.clearInterval(every);
      phone.removeEventListener("change", load);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener(COMM_RAIL_READ, onRead);
    };
  }, [scope, page]);
  return unread;
}

/**
 * The phone's bottom tabs (docs/UI.md "Bottom tabs on phones"): up to four of the menu's items and "More", which opens
 * the whole menu. Below md only. Gone in an open chat and in full-screen editors, and while someone types. globals.css
 * ([data-bottom-tabs]) keeps the page's end clear of it, and
 * --safe-bottom there keeps its labels above Android's navigation bar and the iPhone's home indicator.
 */
export function BottomTabs({ tabs, sections, menuOpen, onMore }: { tabs: BottomTab[]; sections: NavSection[]; menuOpen: boolean; onMore: (button: HTMLElement) => void }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { pendingHref } = useNavPending();
  const typing = useTyping();
  const away = hidesBottomTabs(pathname, search);
  const home = pathname.match(/^\/(s|agency)\/([^/]+)/);
  const wants = tabs.some((t) => t.badge);
  const scope = !away && wants && home ? `${home[1] === "s" ? "account" : "agency"}=${home[2]}` : null;
  const unread = useUnread(scope, `${pathname}?${search}`);
  if (away) return null;

  const active = activeNavHref(sections, pathname, pendingHref?.split("?")[0] ?? null);
  const onTab = tabs.some((t) => t.href === active);
  const item = (on: boolean) =>
    cn(
      "relative flex h-14 min-w-0 touch-manipulation flex-col items-center justify-center gap-1 text-[10px] leading-none font-medium select-none active:bg-surface-muted",
      // The brand colour pulled towards the ink (docs/UI.md "Chat bubbles"): a 10px label in plain brand is dim in dark mode.
      on ? "text-bubble-link" : "text-muted",
    );
  const pill = (on: boolean) => cn("relative grid h-6 w-11 place-items-center rounded-full", on && "bg-brand-soft");
  return (
    <nav
      aria-label="Tabs"
      data-bottom-tabs=""
      hidden={typing}
      className="fixed inset-x-0 bottom-0 z-40 grid auto-cols-fr grid-flow-col border-t border-line bg-surface/95 pr-(--safe-right) pb-(--safe-bottom) pl-(--safe-left) backdrop-blur-md md:hidden print:hidden"
    >
      {tabs.map((t) => {
        const Icon = NAV_ICONS[t.icon];
        const on = t.href === active;
        const n = t.badge ? (unread[t.badge] ?? 0) : 0;
        return (
          <IntentLink key={t.href} href={t.href} data-nav-item="" aria-current={on ? "page" : undefined} className={item(on)}>
            <span className={pill(on)}>
              <Icon className="size-5" aria-hidden />
              {n > 0 ? (
                <span data-tab-badge="" aria-label={`${n} unread`} className="absolute -top-1 left-6 min-w-4 rounded-full bg-brand px-1 text-center text-[10px] leading-4 font-semibold text-on-brand ring-2 ring-surface">
                  {n > 99 ? "99+" : n}
                </span>
              ) : null}
            </span>
            <span className="whitespace-nowrap">{t.label}</span>
          </IntentLink>
        );
      })}
      {/* Lit on every page that isn't one of the tabs. */}
      <button type="button" onClick={(e) => onMore(e.currentTarget)} aria-haspopup="dialog" aria-expanded={menuOpen} data-active={!onTab || undefined} className={item(!onTab)}>
        <span className={pill(!onTab)}>
          <LayoutGrid className="size-5" aria-hidden />
        </span>
        <span className="whitespace-nowrap">More</span>
      </button>
    </nav>
  );
}
