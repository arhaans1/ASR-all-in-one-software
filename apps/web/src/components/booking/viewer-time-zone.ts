"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * The visitor's time zone. The server renders in `fallback` (the calendar's zone) and the browser
 * switches to its own after hydrating, so the two never disagree mid-hydration.
 */
export function useViewerTimeZone(fallback: string) {
  return useSyncExternalStore(
    subscribe,
    () => (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : fallback) || fallback,
    () => fallback,
  );
}
