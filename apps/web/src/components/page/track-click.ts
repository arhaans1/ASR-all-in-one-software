import { buttonEventOf, type ButtonEvent } from "@asr/core/page-links";

/** A button click's Meta event: the Pixel and the Conversions API (same event id), through window.asrTracking. */
export function trackClick(stored: ButtonEvent | undefined) {
  const e = buttonEventOf(stored);
  if (!e) return;
  try {
    const data = e.value !== undefined ? { value: e.value, currency: e.currency ?? "INR" } : {};
    (window as unknown as { asrTracking?: { event?: (n: string, d?: Record<string, unknown>) => unknown } }).asrTracking?.event?.(e.name, data);
  } catch {
    // tracking never blocks a click
  }
}
