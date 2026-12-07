"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { createContext, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Spinner } from "./spinner";

/**
 * Instant feedback when someone clicks a menu item, tab or any in-app link. Server pages can take a moment, so:
 *  - the clicked link is marked at once (`data-nav-pending`: the sidebar lights the item up, other tabs get a brand
 *    tint and a small spinner from globals.css);
 *  - if the page hasn't arrived within ~150 ms, a spinner appears centred over the main content (sidebar and header
 *    stay put), with `aria-busy` on <main> and a polite "Loading" status for screen readers;
 *  - both clear as soon as the new URL is showing (its loading.tsx, which shows the same spinner, or the page).
 * Fast pages never flash anything. Links that open elsewhere (new tab, download, another site, modified clicks) and
 * same-page hash links are left alone.
 */
type NavState = { pendingHref: string | null; start: (href: string) => void };
const NavContext = createContext<NavState>({ pendingHref: null, start: () => {} });
export const useNavPending = () => useContext(NavContext);

const SHOW_AFTER_MS = 150;
const GIVE_UP_MS = 10_000;

function samePage(a: URL, b: URL) {
  return a.pathname === b.pathname && a.search === b.search;
}

export function NavFeedback({ children }: { children: ReactNode }) {
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [showSpinner, setShowSpinner] = useState(false);
  const marked = useRef<HTMLAnchorElement | null>(null);
  const timers = useRef<number[]>([]);

  const clear = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
    marked.current?.removeAttribute("data-nav-pending");
    marked.current = null;
    setPendingHref(null);
    setShowSpinner(false);
  }, []);

  const start = useCallback(
    (href: string, anchor?: HTMLAnchorElement | null) => {
      clear();
      setPendingHref(href);
      if (anchor) {
        anchor.setAttribute("data-nav-pending", "");
        marked.current = anchor;
      }
      timers.current.push(
        window.setTimeout(() => setShowSpinner(true), SHOW_AFTER_MS),
        window.setTimeout(clear, GIVE_UP_MS), // never leave a spinner up forever (e.g. the server failed)
      );
    },
    [clear],
  );

  useEffect(() => {
    function onClick(e: MouseEvent) {
      // Not `defaultPrevented`: next/link prevents the default itself to navigate in-app. An in-app anchor that doesn't
      // navigate can opt out with data-nav-ignore (and the spinner gives up after 10 s anyway).
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.navIgnore !== undefined) return;
      let to: URL;
      try {
        to = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      const here = new URL(window.location.href);
      if (to.origin !== here.origin || samePage(to, here) || to.pathname.startsWith("/api/")) return;
      start(to.pathname + to.search, a);
    }
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", clear);
    window.addEventListener("pageshow", clear);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", clear);
      window.removeEventListener("pageshow", clear);
    };
  }, [start, clear]);

  return (
    <NavContext.Provider value={{ pendingHref, start }}>
      <Suspense fallback={null}>
        <ClearOnArrive onArrive={clear} />
      </Suspense>
      {children}
      {showSpinner ? <MainSpinner /> : null}
    </NavContext.Provider>
  );
}

/** Clears the pending state once the URL (path or query) has changed: the new page or its loading screen is up. */
function ClearOnArrive({ onArrive }: { onArrive: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    onArrive();
  }, [pathname, search, onArrive]);
  return null;
}

/** The spinner over the main content area while a slow page loads (the sidebar/header stay usable). */
function MainSpinner() {
  useEffect(() => {
    const main = document.querySelector("main");
    main?.setAttribute("aria-busy", "true");
    return () => main?.removeAttribute("aria-busy");
  }, []);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 bottom-0 z-20 flex items-center justify-center lg:top-0 lg:left-64" data-testid="nav-spinner">
      <Spinner />
    </div>
  );
}
