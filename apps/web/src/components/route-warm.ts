"use client";

import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useContext, useEffect, type RefObject } from "react";

/**
 * Route trees for the menu and tab links (docs/ARCHITECTURE.md "Menu clicks: one request").
 *
 * Before the router can fetch a page ahead, it needs the page's route tree, a small, separate request (`/_tree`, no
 * database work). If a link fetches its page ahead while that tree isn't in hand yet, the router asks for the tree,
 * and only once it arrives for the page. A click in between sends its own request too, and then waits for the
 * fetch-ahead's data anyway: three requests one after another instead of one (about 0.8-1 s instead of 0.5 s at 400 ms
 * latency). The router keeps a tree for `staleTimes.static` (next.config.ts, 30 s).
 *
 * So once a page has landed, the trees of its own tabs (`data-warm`) are fetched on their own, quietly, and, if the
 * pointer is in the menu then (someone going from item to item), those of the menu items nearest it (`data-nav-item`).
 * `IntentLink` fetches a page ahead only when its tree is in hand. Without one, a click is a single request.
 *
 * Not when the pointer only reaches the menu: a click soon after would wait for the tree on its way (727 instead of
 * 482 ms at 400 ms latency). And not for the menu on every landing: every link is two requests, and each carries the
 * person's cookies (8-9 KB) through the proxy and the function, both billed as Fast Origin Transfer. Doing that for 16
 * links each time was an estimated third of the whole app's transfer (docs/ARCHITECTURE.md).
 *
 * Cost: per link, the tree (no database work) and the account layout's title check (one small query), at most once
 * every 25 s, for at most `WARM_MAX` links, one every `WARM_GAP_MS`; nothing on Save-Data, slow connections or a hidden
 * tab.
 */

/** A tree the router holds for 30 s; trusted for a bit less. */
export const TREE_FRESH_MS = 25_000;
/** How long after a tree was asked for it is taken to have arrived (it's a few hundred bytes, no database work). */
export const TREE_READY_MS = 700;
/** At most this many links' trees per warm-up, menu links first. */
export const WARM_MAX = 8;
/** One link's tree at a time, this far apart, so a landing never sends a burst. */
export const WARM_GAP_MS = 120;

const trees = new Map<string, number>();
/** Stops the warm-up under way, if any. */
let stopWarming: (() => void) | null = null;

/**
 * A link is about to be fetched ahead or opened: send no more trees for now. The router serves the newest of its
 * fetches ahead first, at most 4 at a time, so a steady warm-up would keep the hovered page's fetch waiting.
 */
export function pauseRouteWarmup() {
  stopWarming?.();
}

/** The route tree for this path was asked for within the last 25 s and has had time to arrive. */
export function treeReady(path: string, now = Date.now()): boolean {
  const at = trees.get(path);
  return at !== undefined && now - at >= TREE_READY_MS && now - at < TREE_FRESH_MS;
}

/** Menu links in the order to warm them: nearest `near` first, ones not on the screen last. */
function byDistance(links: HTMLAnchorElement[], near: number): HTMLAnchorElement[] {
  const far = (a: HTMLAnchorElement) => {
    const r = a.getBoundingClientRect();
    return r.height ? Math.abs(r.top + r.height / 2 - near) : Number.MAX_VALUE;
  };
  return links
    .map((a) => ({ a, d: far(a) }))
    .sort((x, y) => x.d - y.d)
    .map((x) => x.a);
}

/**
 * The first `WARM_MAX` links (the menu's nearest `pointerY`, the pointer's height on the screen, unless it's null: not
 * in the menu; then the page's tabs; without the open page) whose trees are missing or stale. Fresh ones count toward
 * the `WARM_MAX`, so a warm-up started again soon after sends only what the first one didn't, never further links.
 */
export function linksToWarm(doc: Document, here: string, pointerY: number | null, now = Date.now()): string[] {
  const seen: string[] = [];
  const out: string[] = [];
  const items = pointerY === null ? [] : byDistance([...doc.querySelectorAll<HTMLAnchorElement>("a[data-nav-item]")], pointerY);
  for (const a of [...items, ...doc.querySelectorAll<HTMLAnchorElement>("a[data-warm]")]) {
    const href = a.getAttribute("href");
    if (!href || !href.startsWith("/") || href.startsWith("//") || a.target === "_blank" || a.getAttribute("aria-current") === "page") continue;
    if (href === here || seen.includes(href)) continue;
    seen.push(href);
    const at = trees.get(href);
    if (at === undefined || now - at >= TREE_FRESH_MS) out.push(href);
    if (seen.length >= WARM_MAX) break;
  }
  return out;
}

/** Whether warming is worth it here: not on Save-Data or 2G, not in a hidden tab. */
function warmAllowed(): boolean {
  if (typeof document === "undefined" || document.hidden) return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !(conn?.saveData || (conn?.effectiveType && /(^|-)2g$/.test(conn.effectiveType)));
}

/**
 * Fetches the trees of the page's tab links and, with the pointer in the menu, of the menu links nearest it, one every
 * `WARM_GAP_MS`. `kind: "auto"` on these pages (no partial prerendering) asks only for the tree and the shared layout's
 * shell, never the page's data, so nothing shown later is stale. Returns a function that stops what hasn't been sent.
 */
export function warmRouteTrees(router: AppRouterInstance, here: string, pointerY: number | null): () => void {
  stopWarming?.();
  if (!warmAllowed()) return () => {};
  const queue = linksToWarm(document, here, pointerY);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const next = () => {
    timer = null;
    const path = queue.shift();
    if (!path || !warmAllowed()) return;
    const at = trees.get(path);
    if (at === undefined || Date.now() - at >= TREE_FRESH_MS) {
      trees.set(path, Date.now());
      router.prefetch(path);
    }
    if (queue.length) timer = setTimeout(next, WARM_GAP_MS);
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    queue.length = 0;
    if (stopWarming === stop) stopWarming = null;
  };
  stopWarming = stop;
  next();
  return stop;
}

/**
 * Warms the page's tabs once the page at `here` has landed (when the browser is idle), and the menu's links near the
 * pointer if it is in the menu then (`pointerY`: its height on the screen, else null).
 */
export function useRouteWarmup(here: string, pointerY: RefObject<number | null>) {
  // What `useRouter()` reads, without its throw when no app router is mounted (a component rendered to a string in a test).
  const router = useContext(AppRouterContext);
  useEffect(() => {
    if (!router) return;
    let stop = () => {};
    const warm = () => {
      stop = warmRouteTrees(router, here, pointerY.current);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    const id = w.requestIdleCallback ? w.requestIdleCallback(warm, { timeout: 1500 }) : window.setTimeout(warm, 300);
    return () => {
      if (w.cancelIdleCallback) w.cancelIdleCallback(id);
      else window.clearTimeout(id);
      stop();
    };
  }, [router, here, pointerY]);
}
