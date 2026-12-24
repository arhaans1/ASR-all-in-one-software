import { afterEach, describe, expect, it, vi } from "vitest";
import { chatEnterSends, isTouchDevice } from "@/lib/chat-enter";
import { chatViewport } from "@/lib/chat-viewport";

const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
function device({ coarse, ua = CHROME }: { coarse: boolean; ua?: string }) {
  vi.stubGlobal("window", { navigator: { userAgent: ua }, matchMedia: (q: string) => ({ matches: q === "(pointer: coarse)" && coarse }) });
}
const press = (over: Partial<{ key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; composing: boolean }> = {}) =>
  chatEnterSends({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, ...over, nativeEvent: { isComposing: over.composing ?? false } });

afterEach(() => vi.unstubAllGlobals());

describe("Enter in chat boxes", () => {
  it("desktop: Enter sends, Shift+Enter is a new line", () => {
    device({ coarse: false });
    expect(press()).toBe(true);
    expect(press({ shiftKey: true })).toBe(false);
    expect(press({ ctrlKey: true })).toBe(true);
    expect(press({ metaKey: true })).toBe(true);
  });

  it("phone or tablet: Enter is a new line; Ctrl/Cmd+Enter on a connected keyboard sends", () => {
    device({ coarse: true });
    expect(press()).toBe(false);
    expect(press({ shiftKey: true })).toBe(false);
    expect(press({ ctrlKey: true })).toBe(true);
    expect(press({ metaKey: true })).toBe(true);
  });

  it("the phone app: Enter is a new line whatever the pointer says", () => {
    for (const platform of ["android", "ios"]) {
      device({ coarse: false, ua: `${CHROME} ASRCRMApp/${platform}` });
      expect(isTouchDevice()).toBe(true);
      expect(press()).toBe(false);
    }
  });

  it("other keys, and Enter that picks a word while typing Hindi or Japanese, never send", () => {
    device({ coarse: false });
    expect(press({ key: "a" })).toBe(false);
    expect(press({ composing: true })).toBe(false);
    expect(press({ composing: true, ctrlKey: true })).toBe(false);
  });

  it("is a desktop on the server", () => expect(isTouchDevice()).toBe(false));
});

describe("chatViewport", () => {
  it("fills the visible part, and tells a keyboard from a browser bar", () => {
    expect(chatViewport({ height: 844, offsetTop: 0, scale: 1 }, 844)).toEqual({ height: 844, top: 0, keyboard: false });
    expect(chatViewport({ height: 780.4, offsetTop: 0, scale: 1 }, 844)).toEqual({ height: 780, top: 0, keyboard: false });
    expect(chatViewport({ height: 508, offsetTop: 90.3, scale: 1 }, 844)).toEqual({ height: 508, top: 90, keyboard: true });
  });
  it("leaves the page alone while zoomed in", () => expect(chatViewport({ height: 400, offsetTop: 10, scale: 2 }, 844)).toBeNull());
});
