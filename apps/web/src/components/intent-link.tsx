"use client";

import Link from "next/link";
// What `useRouter()` reads, without its throw when no app router is mounted (a dialog rendered to a string in a test).
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useContext, useEffect, useRef, type ComponentProps, type FocusEvent, type MouseEvent, type TouchEvent } from "react";
import { pauseRouteWarmup, treeReady } from "./route-warm";

/**
 * How long the pointer rests on a link before its page is fetched. Long enough that sweeping the pointer down the
 * sidebar fetches nothing, short enough that the page is usually in hand by the time the click lands (people rest on a
 * link for 200-400 ms before clicking).
 */
export const INTENT_DELAY_MS = 60;

/**
 * A page fetched ahead is kept by the router for `staleTimes.static` (next.config.ts, 30 s). Within that window a second
 * hover doesn't fetch it again.
 */
const FRESH_MS = 25_000;
const fetched = new Map<string, number>();

/** Only same-site paths are fetched ahead: not other sites, mail links or links that open a new tab. */
function intentHref(href: ComponentProps<typeof Link>["href"], target: string | undefined): string | null {
  if (typeof href !== "string" || (target && target !== "_self")) return null;
  return href.startsWith("/") && !href.startsWith("//") ? href : null;
}

/**
 * App pages are rendered per request with no loading screen (docs/ARCHITECTURE.md "No loading screens in the app"),
 * so a plain `Link` can only fetch the shared layout ahead and the click still waits for the server. This fetches the
 * whole page (its data included) once the pointer rests on the link, a finger touches it or it gets keyboard focus, so
 * the click usually shows the page at once.
 *
 * It fetches ahead only when the page's route tree is already in hand (`treeReady`, components/route-warm.ts: the
 * menu and page tabs fetch theirs once a page lands). Without it, a fetch ahead first waits for the tree and a click in
 * between turns one request into three, one after another (docs/ARCHITECTURE.md "Menu clicks: one request"), so such
 * a link just loads on click, in one request.
 *
 * It doesn't fetch on sight: a plain `Link` asks the server for every app link that scrolls into view (15 requests on
 * one funnel page, each running the account layout and the page title's reads), which only gives the layout and costs
 * a request and a few database transactions each. Every link in the app is this one (`import { IntentLink as Link }`;
 * test/links-intent-only.test.ts keeps it that way).
 *
 * Passing `prefetch` gives a plain `Link` with that setting: `prefetch={false}` (downloads such as CSV exports) fetches
 * nothing ahead, not even on hover.
 */
export function IntentLink({ href, prefetch, target, onClick, onMouseEnter, onMouseLeave, onTouchStart, onFocus, ...rest }: ComponentProps<typeof Link>) {
  const router = useContext(AppRouterContext);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const path = prefetch === undefined && router ? intentHref(href, target) : null;
  if (path === null) {
    return <Link href={href} prefetch={prefetch === undefined ? false : prefetch} target={target} onClick={onClick} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} onTouchStart={onTouchStart} onFocus={onFocus} {...rest} />;
  }
  const fetchNow = () => {
    clear();
    pauseRouteWarmup();
    const now = Date.now();
    const last = fetched.get(path);
    if ((last !== undefined && now - last < FRESH_MS) || !treeReady(path, now)) return;
    fetched.set(path, now);
    // `kind: "full"` (PrefetchKind.FULL) fetches the page's data too, not only its layout. The enum lives in a private
    // Next module, so its string value is passed.
    router?.prefetch(path, { kind: "full" } as unknown as Parameters<typeof router.prefetch>[1]);
  };
  const soon = () => {
    clear();
    pauseRouteWarmup();
    timer.current = setTimeout(fetchNow, INTENT_DELAY_MS);
  };
  return (
    <Link
      href={href}
      prefetch={false}
      target={target}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        // Clicked before the rest ran out: the click's own request loads the page, so don't fetch it twice.
        clear();
        fetched.set(path, Date.now());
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
