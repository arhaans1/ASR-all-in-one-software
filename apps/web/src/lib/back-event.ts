/**
 * Back closes what's open over the page (a dialog, a panel) before it leaves the page: the browser's Back button or
 * gesture, and Android's Back in the phone app, which asks with BACK_EVENT (docs/MOBILE-APP.md "Android's Back button").
 *
 * The browser only tells a page about Back after moving one history entry back. So opening something adds an extra entry
 * for the same page (the "guard") and Back lands on the page's own entry (the "base"), where the thing open is closed.
 * Still open after that (it asked "Discard this contact?")? We step forward onto the guard again. Closed some other way,
 * the guard stays, and the next Back passes over both entries: taking it off right away would race with a page change
 * that follows a save.
 */
export const BACK_EVENT = "asr-app-back";

type Mark = { guard?: string; base?: string };
const markOf = (state: unknown) => (state as { asrBack?: Mark } | null)?.asrBack;

const open: (() => void)[] = [];
/** The guard the browser is on now, and its latest state and address. */
let guard: string | null = null;
let latest: { state: unknown; href: string } | null = null;
/** After a Back was taken, until it's settled whether something is still open and we're on the guard again. */
let settling = false;
let adding = false;

function remember() {
  guard = markOf(window.history.state)?.guard ?? null;
  latest = guard ? { state: window.history.state, href: window.location.href } : null;
}

function addGuard() {
  if (guard || settling) return;
  const id = `${Date.now()}-${Math.random()}`;
  const state = window.history.state as object | null;
  window.history.replaceState({ ...state, asrBack: { base: id } }, "");
  adding = true;
  try {
    window.history.pushState({ ...state, asrBack: { guard: id } }, "");
  } finally {
    adding = false;
  }
}

function onPop(e: PopStateEvent) {
  const mark = markOf(e.state);
  if (settling && mark?.guard) {
    settling = false;
    remember();
    e.stopImmediatePropagation(); // the same page: nothing for the router to do
    return;
  }
  settling = false;
  const from = latest;
  const back = guard !== null && mark?.base === guard;
  remember();
  if (!back || !from) return;
  e.stopImmediatePropagation();
  // What the router or the page wrote while on the guard (a filter in the address, fresh data) belongs to this page.
  window.history.replaceState({ ...(from.state as object), asrBack: mark }, "", from.href);
  const close = open.at(-1);
  if (!close) return window.history.back();
  settling = true;
  close();
  setTimeout(() => {
    if (!settling) return;
    if (open.length) window.history.forward();
    else settling = false;
  }, 0);
}

if (typeof window !== "undefined") {
  // The router rewrites an entry's state without our mark, and copies it onto new entries: keep it where it belongs.
  const { pushState, replaceState } = window.history;
  window.history.pushState = function (data: unknown, unused: string, url?: string | URL | null) {
    const clean = adding || !markOf(data) ? data : { ...(data as object), asrBack: undefined };
    pushState.call(window.history, clean, unused, url);
    settling = false;
    remember();
  };
  window.history.replaceState = function (data: unknown, unused: string, url?: string | URL | null) {
    const mark = markOf(window.history.state);
    replaceState.call(window.history, mark && !markOf(data) ? { ...(data as object | null), asrBack: mark } : data, unused, url);
    remember();
  };
  remember();
  window.addEventListener("popstate", onPop, true);
}

function onBack(e: Event) {
  const close = open.at(-1);
  if (!close || e.defaultPrevented) return;
  e.preventDefault();
  close();
}

/** Back calls `close` instead of leaving the page, until the returned function runs. The one opened last goes first. */
export function takeBack(close: () => void): () => void {
  if (!open.length) window.addEventListener(BACK_EVENT, onBack);
  open.push(close);
  addGuard();
  return () => {
    const i = open.lastIndexOf(close);
    if (i >= 0) open.splice(i, 1);
    if (!open.length) window.removeEventListener(BACK_EVENT, onBack);
  };
}
