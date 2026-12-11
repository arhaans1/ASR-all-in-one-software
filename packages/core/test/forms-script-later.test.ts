import { describe, expect, it, vi } from "vitest";
import { FORMS_SCRIPT_LATER, FORMS_SCRIPT_TAG, formsScriptTag } from "../src";

type Listener = (e: FakeEvent) => void;
type FakeEvent = { type: string; target?: unknown; button?: number; defaultPrevented?: boolean; preventDefault?: () => void };
type FakeScript = { src: string; attrs: Record<string, string>; setAttribute: (k: string, v: string) => void; onload?: () => void; onerror?: () => void };

/** A window and document just big enough for the loader: listeners, readyState, timers and appended scripts. */
function page(readyState: "loading" | "complete" = "loading") {
  const listeners = new Map<string, Listener[]>();
  const on = (scope: string) => ({
    addEventListener: (t: string, f: Listener) => listeners.set(`${scope}:${t}`, [...(listeners.get(`${scope}:${t}`) ?? []), f]),
    removeEventListener: (t: string, f: Listener) => listeners.set(`${scope}:${t}`, (listeners.get(`${scope}:${t}`) ?? []).filter((x) => x !== f)),
  });
  const scripts: FakeScript[] = [];
  const timers: (() => void)[] = [];
  const w: Record<string, unknown> = { ...on("w") };
  const d = {
    ...on("d"),
    readyState,
    createElement: () => {
      const s: FakeScript = { src: "", attrs: {}, setAttribute: (k, v) => (s.attrs[k] = v) };
      return s;
    },
    head: { appendChild: (s: FakeScript) => scripts.push(s) },
  };
  const fire = (scope: "w" | "d", e: FakeEvent) => {
    for (const f of listeners.get(`${scope}:${e.type}`) ?? []) f(e);
  };
  vi.stubGlobal("setTimeout", (f: () => void) => timers.push(f));
  const code = FORMS_SCRIPT_LATER.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
  new Function("window", "document", code)(w, d);
  const runTimers = () => timers.splice(0).forEach((f) => f());
  return { w, d, scripts, fire, runTimers, listeners };
}

const button = (popup = true) => ({ closest: (sel: string) => (popup && sel.includes("data-asr-popup") ? clicked : null) });
const clicked = { click: vi.fn() };
const click = (target: unknown) => {
  const e: FakeEvent = { type: "click", target, button: 0, defaultPrevented: false };
  e.preventDefault = () => (e.defaultPrevented = true);
  return e;
};

describe("forms script for pop-up-only pages (docs/FUNNELS.md \"Speed\")", () => {
  it("is asked for once the page has loaded, not while it loads", () => {
    const p = page();
    expect(p.scripts).toHaveLength(0);
    p.fire("w", { type: "load" });
    p.runTimers();
    expect(p.scripts).toHaveLength(1);
    expect(p.scripts[0]).toMatchObject({ src: "/forms.js", attrs: { "data-asr-forms": "" } });
    expect(p.w.asrFormsMoved).toBeUndefined();
    // Only once; a move while it downloads still counts for the pop-up preload, until the script has run.
    p.fire("w", { type: "scroll" });
    expect(p.scripts).toHaveLength(1);
    expect(p.w.asrFormsMoved).toBe(1);
    p.scripts[0]!.onload!();
    for (const t of ["pointerdown", "touchstart", "keydown", "scroll", "mousemove"]) expect(p.listeners.get(`w:${t}`), t).toEqual([]);
    expect(p.listeners.get("d:click")).toEqual([]);
  });

  it("is asked for at the visitor's first move, which then counts for the pop-up preload", () => {
    const p = page();
    p.fire("w", { type: "mousemove" });
    expect(p.scripts).toHaveLength(1);
    expect(p.w.asrFormsMoved).toBe(1);
    p.fire("w", { type: "load" });
    p.runTimers();
    expect(p.scripts).toHaveLength(1);
  });

  it("holds a pop-up click until the script has arrived, then opens it", () => {
    clicked.click.mockClear();
    const p = page();
    const other = click(button(false));
    p.fire("d", other);
    expect(other.defaultPrevented).toBe(false);
    const e = click(button());
    p.fire("d", e);
    expect(e.defaultPrevented).toBe(true);
    expect(p.scripts).toHaveLength(1);
    expect(clicked.click).not.toHaveBeenCalled();
    p.w.asrForms = {};
    p.scripts[0]!.onload!();
    expect(clicked.click).toHaveBeenCalledTimes(1);
    // From then on clicks are the forms script's own.
    const later = click(button());
    p.fire("d", later);
    expect(later.defaultPrevented).toBe(false);
  });

  it("lets clicks through again if the script can't load", () => {
    clicked.click.mockClear();
    const p = page();
    p.fire("d", click(button()));
    p.scripts[0]!.onerror!();
    expect(clicked.click).not.toHaveBeenCalled();
    const again = click(button());
    p.fire("d", again);
    expect(again.defaultPrevented).toBe(false);
  });

  it("on a page that has already loaded, is asked for straight away", () => {
    const p = page("complete");
    p.runTimers();
    expect(p.scripts).toHaveLength(1);
  });

  it("custom and embedded forms keep the script at once; pop-up buttons get it later", () => {
    expect(formsScriptTag('<form data-asr-form="x">')).toBe(FORMS_SCRIPT_TAG);
    expect(formsScriptTag('<div data-asr-embed="x"></div><a data-asr-popup="y">')).toBe(FORMS_SCRIPT_TAG);
    expect(formsScriptTag('<a data-asr-popup="y">Go</a>')).toBe(FORMS_SCRIPT_LATER);
    expect(formsScriptTag('<a href="#popup:8779f2dc-8ffe-4ccb-a6db-1860862615ab">Go</a>')).toBe(FORMS_SCRIPT_LATER);
  });
});
