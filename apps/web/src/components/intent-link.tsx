"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentProps, type FocusEvent, type MouseEvent, type TouchEvent } from "react";

/**
 * How long the pointer rests on a link before its page is fetched. Long enough that sweeping the pointer down the
 * sidebar fetches nothing, short enough that the page is usually in hand by the time the click lands (people rest on a
 * link for 200-400 ms before clicking).
 */
export const INTENT_DELAY_MS = 90;

/**
 * A page fetched ahead is kept by the router for `staleTimes.static` (next.config.ts, 30 s). Within that window a second
 * hover doesn't fetch it again.
 */
const FRESH_MS = 25_000;
const fetched = new Map<string, number>();

/**
 * App pages are rendered per request with no loading screen (docs/ARCHITECTURE.md "No loading screens in the app"),
 * so a plain `Link` can only fetch the shared layout ahead and the click still waits for the server. This fetches the
 * whole page (its data included) once the pointer rests on the link, a finger touches it or it gets keyboard focus, so
 * the click usually shows the page at once.
 *
 * It doesn't fetch on sight: a plain `Link` asks the server for every app link that scrolls into view (about 25 menu
 * items on each page load, each its own server request), which only gives the layout and costs a request each.
 */
export function IntentLink({ href, prefetch = false, onClick, onMouseEnter, onMouseLeave, onTouchStart, onFocus, ...rest }: ComponentProps<typeof Link> & { href: string }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const fetchNow = () => {
    clear();
    const last = fetched.get(href);
    if (last !== undefined && Date.now() - last < FRESH_MS) return;
    fetched.set(href, Date.now());
    // `kind: "full"` (PrefetchKind.FULL) fetches the page's data too, not only its layout. The enum lives in a private
    // Next module, so its string value is passed.
    router.prefetch(href, { kind: "full" } as unknown as Parameters<typeof router.prefetch>[1]);
  };
  const soon = () => {
    clear();
    timer.current = setTimeout(fetchNow, INTENT_DELAY_MS);
  };
  return (
    <Link
      href={href}
      prefetch={prefetch}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        // Clicked before the rest ran out: the click's own request loads the page, so don't fetch it twice.
        clear();
        fetched.set(href, Date.now());
        onClick?.(e);
      }}
      onMouseEnter={(e: MouseEvent<HTMLAnchorElement>) => {
        onMouseEnter?.(e);
        soon();
      }}
      onMouseLeave={(e: MouseEvent<HTMLAnchorElement>) => {
        onMouseLeave?.(e);
        clear();
      }}
      onTouchStart={(e: TouchEvent<HTMLAnchorElement>) => {
        onTouchStart?.(e);
        fetchNow();
      }}
      onFocus={(e: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(e);
        soon();
      }}
      {...rest}
    />
  );
}
