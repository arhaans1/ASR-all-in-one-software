import { nativePlatformOf } from "./native-app-ua";

/**
 * What Enter does in a chat box (docs/UI.md "Chat boxes"). With a mouse: Enter sends, Shift+Enter is a new line. On a
 * phone or tablet (a touch screen is the main pointer, or the ASR CRM app): Enter is a new line and the Send button
 * sends. Ctrl/Cmd+Enter sends everywhere (a keyboard connected to a tablet).
 */
export function isTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  // The main pointer, not "has a touch screen": a laptop with a touch screen keeps the desktop keys.
  return nativePlatformOf(window.navigator?.userAgent) !== null || !!window.matchMedia?.("(pointer: coarse)").matches;
}

type EnterEvent = { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; nativeEvent: { isComposing?: boolean } };

/** Whether this key press sends the message. If not, leave the event alone: the browser adds the line break. */
export function chatEnterSends(e: EnterEvent): boolean {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return false;
  if (e.ctrlKey || e.metaKey) return true;
  return !e.shiftKey && !isTouchDevice();
}
