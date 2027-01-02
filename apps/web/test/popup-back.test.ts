import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Back on a public page with a pop-up open (docs/FUNNELS.md "Back closes the pop-up"). Real browsers: e2e 358; here, what
// Chromium can't show: Safari's rule about taps, and our own payment windows.
type Entry = Record<string, unknown> | null;
let entries: Entry[];
let at: number;
let win: EventTarget & Record<string, unknown>;
let touched: boolean;
let closeStripe: ReturnType<typeof vi.fn> | null;

const pop = (to: number) => {
  at = to;
  win.dispatchEvent(Object.assign(new Event("popstate"), { state: entries[at] }));
};
const load = async (agent: string) => {
  vi.stubGlobal("navigator", { userAgent: agent, userActivation: { get isActive() { return touched; }, get hasBeenActive() { return touched; } } });
  return import("@/lib/popup-back");
};
const tap = () => {
  touched = true;
  win.dispatchEvent(new Event("pointerup"));
};
const gateway = (open: boolean) => win.dispatchEvent(Object.assign(new Event("asr:gateway-window"), { detail: { open } }));

const CHROME = "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/140 Mobile/15E148 Safari/604.1";

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  entries = [{ __NA: true }];
  at = 0;
  touched = false;
  closeStripe = null;
  win = Object.assign(new EventTarget(), {
    history: {
      get state() {
        return entries[at];
      },
      pushState(s: Entry) {
        entries = [...entries.slice(0, at + 1), s];
        at++;
      },
      back: () => pop(at - 1),
    },
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { querySelector: () => (closeStripe ? { click: closeStripe } : null) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Back with a pop-up open", () => {
  it("keeps the page's own state, closes once, and leaves nothing behind when closed with ×", async () => {
    const { popupOpened } = await load(CHROME);
    touched = true;
    const close = vi.fn();
    const done = popupOpened(close);
    expect(entries).toEqual([{ __NA: true }, { __NA: true, asrPopup: 1 }]);
    pop(0);
    expect(close).toHaveBeenCalledTimes(1);
    done();
    vi.runAllTimers();
    expect(at).toBe(0);
    const again = popupOpened(close);
    expect(at).toBe(1);
    again();
    vi.runAllTimers();
    expect(at).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("on an iPhone, one that opened by itself waits for the first touch; Chrome doesn't", async () => {
    let m = await load(IPHONE);
    m.popupOpened(() => {});
    expect(entries).toHaveLength(1);
    tap();
    expect(entries).toHaveLength(2);
    vi.resetModules();
    entries = [null];
    at = 0;
    touched = false;
    m = await load(CHROME);
    m.popupOpened(() => {});
    expect(entries).toHaveLength(2);
  });

  it("with a payment window on top, Back never closes the pop-up under it, and closes our own window", async () => {
    const { popupOpened } = await load(CHROME);
    touched = true;
    const close = vi.fn();
    popupOpened(close);
    gateway(true);
    closeStripe = vi.fn();
    pop(0);
    expect(close).not.toHaveBeenCalled();
    expect(closeStripe).toHaveBeenCalledTimes(1);
    gateway(false);
    expect(entries[at]).toMatchObject({ asrPopup: 1 });
    pop(0);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the page loaded again on our entry steps off it", async () => {
    entries = [null, { asrPopup: 1 }];
    at = 1;
    await load(CHROME);
    vi.runAllTimers();
    expect(at).toBe(0);
  });
});
