"use client";

import { LayoutGrid, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { buttonClass } from "@/components/ui";
import { INTENT_DELAY_MS } from "@/components/intent-link";

/** Fetches the portal's first page ahead (Chrome's speculation rules; other browsers ignore them), signed-in copy. */
function prefetchPage(path: string) {
  try {
    if (!HTMLScriptElement.supports?.("speculationrules") || document.querySelector(`script[data-portal-prefetch="${path}"]`)) return;
    const s = document.createElement("script");
    s.type = "speculationrules";
    s.dataset.portalPrefetch = path;
    s.textContent = JSON.stringify({ prefetch: [{ source: "list", urls: [path] }] });
    document.head.append(s);
  } catch {
    // no prefetch: the click still goes straight there
  }
}

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): opens this account's member portal in the same tab, signed
 * in as the team member themselves, with every course and the community.
 *
 * When the pointer rests on it (or a finger touches it, or it gets keyboard focus) it signs them in ahead (POST to the
 * same route) and fetches the portal's first page, so the click usually shows the portal at once. A click before that
 * finished waits for it; without JavaScript, or opened in a new tab on purpose, the link does the same sign-in itself.
 */
export function OpenPortalButton({ subAccountId, portalId }: { subAccountId: string; /** One of the account's other portals (docs/MULTI-PORTAL.md). */ portalId?: string }) {
  const href = `/s/${subAccountId}/open-portal${portalId && portalId !== subAccountId ? `?portal=${portalId}` : ""}`;
  const ready = useRef<Promise<string | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [opening, setOpening] = useState(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  // Back from the portal (the browser's back/forward cache keeps this page as it was): the button again, not a spinner.
  useEffect(() => {
    const back = (e: PageTransitionEvent) => e.persisted && setOpening(false);
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  const prepare = () => {
    clear();
    ready.current ??= fetch(href, { method: "POST" })
      .then((r) => (r.ok ? (r.json() as Promise<{ home?: unknown }>) : null))
      .then((j) => {
        const home = typeof j?.home === "string" && j.home.startsWith("/learn/") ? j.home : null;
        if (home) prefetchPage(home);
        else ready.current = null; // refused or failed: the click's own request shows why
        return home;
      })
      .catch(() => {
        ready.current = null;
        return null;
      });
    return ready.current;
  };
  const soon = () => {
    clear();
    if (!ready.current) timer.current = setTimeout(prepare, INTENT_DELAY_MS);
  };

  const onClick = async (e: MouseEvent<HTMLAnchorElement>) => {
    // A new tab or window on purpose (Ctrl/Cmd/Shift-click, middle click): the link signs in there.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setOpening(true);
    const home = await prepare();
    window.location.assign(home ?? href);
  };

  return (
    <a
      href={href}
      onClick={onClick}
      onMouseEnter={soon}
      onMouseLeave={clear}
      onTouchStart={prepare}
      onFocus={soon}
      aria-busy={opening || undefined}
      className={buttonClass("secondary")}
      data-testid="open-member-portal"
    >
      {opening ? <Loader2 className="animate-spin" aria-hidden /> : <LayoutGrid aria-hidden />}
      Open member portal
    </a>
  );
}
