import { afterEach, describe, expect, it, vi } from "vitest";
import { whenPhoneFocused } from "@/form-lite/phone-focus";

// The light form and light section pages fetch libphonenumber's metadata only once a phone field gets focus.
type Listener = (e: { target: unknown }) => void;
const fakeDocument = (active: unknown = null) => {
  const listeners = new Set<Listener>();
  return {
    listeners,
    activeElement: active,
    addEventListener: (_t: string, l: Listener) => listeners.add(l),
    removeEventListener: (_t: string, l: Listener) => listeners.delete(l),
    focus: (target: unknown) => [...listeners].forEach((l) => l({ target })),
  };
};
const el = (selector: string | null) => ({ matches: (s: string) => s === selector });

afterEach(() => vi.unstubAllGlobals());

describe("phone metadata on focus", () => {
  it("waits for a phone field to get focus, then loads once", () => {
    const doc = fakeDocument();
    vi.stubGlobal("document", doc);
    const load = vi.fn();
    whenPhoneFocused(load);
    expect(load).not.toHaveBeenCalled();
    doc.focus(el('input[type="email"]'));
    doc.focus(null);
    expect(load).not.toHaveBeenCalled();
    doc.focus(el('input[type="tel"]'));
    doc.focus(el('input[type="tel"]'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(doc.listeners.size).toBe(0);
  });

  it("loads at once when a phone field already has focus", () => {
    const doc = fakeDocument(el('input[type="tel"]'));
    vi.stubGlobal("document", doc);
    const load = vi.fn();
    whenPhoneFocused(load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(doc.listeners.size).toBe(0);
  });
});
