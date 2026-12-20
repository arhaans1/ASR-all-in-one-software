"use client";

import { useEffect, useRef } from "react";

/**
 * "You have unsaved changes" (QA 20 Dec): editors and forms that keep edits until Save ask before they're thrown away.
 * `useUnsavedChanges(dirty)` asks before the tab closes or reloads (the browser's own prompt) and before an in-app link
 * leaves the page; `confirmDiscard()` is the same question for closing a drawer or dialog.
 */
export const UNSAVED_PROMPT = "You have unsaved changes. Leave without saving them?";

export function confirmDiscard(message = UNSAVED_PROMPT): boolean {
  return typeof window === "undefined" || window.confirm(message);
}

/** `dirty`: a flag, or a function read at the moment of leaving. */
export function useUnsavedChanges(dirty: boolean | (() => boolean)) {
  const latest = useRef(dirty);
  latest.current = dirty;
  useEffect(() => {
    const isDirty = () => (typeof latest.current === "function" ? latest.current() : latest.current);
    const onUnload = (e: BeforeUnloadEvent) => {
      if (isDirty()) e.preventDefault();
    };
    // In-app links: asked in the capture phase, before the router sees the click (a declined click goes nowhere).
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return; // another site: the browser's own prompt asks
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (isDirty() && !confirmDiscard()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
}
