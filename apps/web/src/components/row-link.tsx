"use client";

import { useEffect, type ComponentProps } from "react";
import { IntentLink } from "./intent-link";

/**
 * Rows and cards that open one thing (docs/UI.md "Rows you can click anywhere"): put `data-click-row` on the row and
 * use `RowLink` for its title. globals.css stretches the link over the card (in a table, over its own cell) and lifts
 * the row's other controls above it. The listener here covers what the stretched link can't: the other cells of a table
 * row (Safari doesn't keep a stretched link inside a <tr>), anything drawn above the link, and rows whose main control
 * is a button (`useRowClicks` + `data-row-link` on the button).
 */

/** Clicks on these do their own thing and never open the row. */
const OWN_CLICK =
  "a,button,input,select,textarea,label,summary,option,iframe,video,audio,dialog,[role=button],[role=switch],[role=checkbox],[role=dialog],[role=menu],[role=menuitem],[role=listbox],[contenteditable],[aria-disabled=true],[data-row-ignore]";

/** The row's own link or button for a click that landed on nothing else, or null. */
function rowTarget(e: MouseEvent): HTMLElement | null {
  if (e.defaultPrevented || !(e.target instanceof Element)) return null;
  const row = e.target.closest("[data-click-row]");
  const own = e.target.closest(OWN_CLICK);
  if (!row || (own && row.contains(own))) return null;
  // Someone selecting text in the row (an address, a phone number) isn't opening it.
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim() && row.contains(sel.anchorNode)) return null;
  return row.querySelector<HTMLElement>("[data-row-link]");
}

function onClick(e: MouseEvent) {
  if (e.button !== 0) return;
  // The same click on the link itself, so Ctrl / Cmd / Shift + click still open a new tab or window.
  rowTarget(e)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: e.detail, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey }));
}

/** Middle click opens a link in a new tab. */
function onAuxClick(e: MouseEvent) {
  if (e.button !== 1) return;
  const target = rowTarget(e);
  if (target instanceof HTMLAnchorElement) window.open(target.href, "_blank", "noopener");
}

let users = 0;

/** One listener for the page, however many rows it has. */
export function useRowClicks() {
  useEffect(() => {
    if (users++ === 0) {
      document.addEventListener("click", onClick);
      document.addEventListener("auxclick", onAuxClick);
    }
    return () => {
      if (--users > 0) return;
      document.removeEventListener("click", onClick);
      document.removeEventListener("auxclick", onAuxClick);
    };
  }, []);
}

/** A row's or card's main link; the nearest parent with `data-click-row` opens it from anywhere. */
export function RowLink(props: ComponentProps<typeof IntentLink>) {
  useRowClicks();
  // Not draggable itself, so rows that are dragged still drag as rows.
  return <IntentLink draggable={false} {...props} data-row-link="" />;
}
