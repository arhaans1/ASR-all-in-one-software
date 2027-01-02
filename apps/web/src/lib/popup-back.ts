import { GATEWAY_WINDOW_EVENT } from "./checkout-popup";

/**
 * Back closes an open pop-up on a public page instead of leaving the page (docs/FUNNELS.md "Back closes the pop-up";
 * /forms.js does the same for its own pop-ups). Opening adds a history entry at the same address, marked in its state;
 * Back lands on the page's own entry and the pop-up closes. Closed any other way, we step back off the entry, so the
 * visitor never has to press Back twice.
 *
 * The app's own dialogs use lib/back-event.ts, which leaves its extra entry behind: fine with a page to go back to, but
 * public pages are often the first page of Instagram's or Facebook's browser.
 */
const MARK = "asrPopup";
const TOUCHES = ["pointerup", "touchend", "click", "keydown"];

type Watcher = { onclose: (() => void) | null; destroy: () => void };

let current: (() => void) | null = null;
/** We're stepping off our own entry: that popstate is ours. */
let stepping = false;
/** A gateway's payment window is open over the pop-up: Back belongs to it. */
let paying = false;
let watcher: Watcher | null = null;

const marked = (state: unknown = window.history.state) => Boolean((state as Record<string, unknown> | null)?.[MARK]);

/**
 * Safari ignores for good an entry added without a recent tap, so there it waits for one. Chrome only ignores it until
 * the visitor touches the page.
 */
const canAdd = () => !navigator.userActivation || navigator.userActivation.isActive || /Chrom(e|ium)\//.test(navigator.userAgent);

function add() {
  if (!current || paying || marked() || !canAdd()) return;
  try {
    window.history.pushState({ ...(window.history.state as object | null), [MARK]: 1 }, "");
  } catch {
    // Too many entries, or a frame that may not: Back then works as it did before.
  }
}

function onTouch() {
  unwatch();
  add();
}

function unwatch() {
  watcher?.destroy();
  watcher = null;
}

/** A pop-up that opened by itself before any touch: Chrome on Android hands Back to a CloseWatcher even then. */
function watch() {
  const Watch = (window as unknown as { CloseWatcher?: new () => Watcher }).CloseWatcher;
  if (!Watch || navigator.userActivation?.hasBeenActive !== false) return;
  try {
    watcher = new Watch();
    watcher.onclose = () => {
      watcher = null;
      current?.();
    };
  } catch {
    watcher = null;
  }
}

/** Off an entry of ours with no pop-up open (closed with ×, or the page was loaded again on it). */
function stepOff() {
  setTimeout(() => {
    if (current || stepping || !marked()) return;
    stepping = true;
    setTimeout(() => (stepping = false), 1000);
    window.history.back();
  }, 0);
}

function onPop(e: PopStateEvent) {
  const on = marked(e.state);
  if (stepping && !on) {
    stepping = false;
    e.stopImmediatePropagation(); // the same page: nothing for anyone else to do
    add(); // opened again meanwhile
  } else if (paying) {
    // Stripe's and PayPal's windows are ours to close; the other gateways see to Back themselves.
    if (current && !on) document.querySelector<HTMLElement>(':is([data-stripe-window], [data-paypal-window]) button[aria-label="Close payment"]')?.click();
  } else if (current && !on) {
    e.stopImmediatePropagation();
    current();
  } else if (!current && on) {
    e.stopImmediatePropagation();
    stepOff(); // Forward onto it
  }
}

function onGateway(e: Event) {
  paying = (e as CustomEvent<{ open?: boolean }>).detail?.open === true;
  if (paying) unwatch();
  else add();
}

// Loaded with the pop-up's own chunk, which every page with pop-ups fetches as soon as it's ready.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", onPop, true);
  window.addEventListener(GATEWAY_WINDOW_EVENT, onGateway);
  stepOff(); // an entry left by a reload, or by coming back from the next page
}

/** A pop-up opened: Back calls `close` until the returned function runs (when it closed). */
export function popupOpened(close: () => void): () => void {
  current = close;
  watch();
  add();
  for (const t of TOUCHES) window.addEventListener(t, onTouch, true);
  return () => {
    for (const t of TOUCHES) window.removeEventListener(t, onTouch, true);
    unwatch();
    current = null;
    stepOff();
  };
}
