"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * The host the page is open on (null while rendering on the server and during hydration, then the browser's). Links
 * to it are the same site: they open in the same tab, so the page's session (the saved contact link, sessionStorage)
 * goes with the visitor.
 */
export function usePageHost(): string | null {
  return useSyncExternalStore(subscribe, () => window.location.host.toLowerCase(), () => null);
}

/**
 * A link's new-tab attributes: an outside http(s) link opens in a new tab; a relative link, or a full link to the host
 * the page is on, stays in this tab. Before the browser's host is known (server render), a full link is treated as
 * outside.
 */
export function newTabProps(href: string, host: string | null): { target?: "_blank"; rel?: string } {
  if (!/^https?:\/\//i.test(href)) return {};
  if (host) {
    try {
      if (new URL(href).host.toLowerCase() === host) return {};
    } catch {
      // Not a link we can read: treat it as outside.
    }
  }
  return { target: "_blank", rel: "noopener noreferrer" };
}
