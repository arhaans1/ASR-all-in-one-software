// @ts-nocheck -- Preact's compat types use `export =`; this file is only built by esbuild for the light pages.
// react-dom for the light section pages (scripts/build-form-lite.mjs): Preact, plus React 19's resource hints. The
// server's render collects preconnects for the document's <head> (server.tsx); in the browser they're already there.
export * from "preact/compat";
export { default } from "preact/compat";

let hints: Set<string> | null = null;

export function preconnect(href: string) {
  hints?.add(href);
}
export function prefetchDNS(href: string) {
  hints?.add(href);
}
export function preload() {}
export function preinit() {}

/** The origins `render` asked to connect to early. */
export function collectHints<T>(render: () => T): { result: T; hints: string[] } {
  hints = new Set();
  try {
    const result = render();
    return { result, hints: [...hints] };
  } finally {
    hints = null;
  }
}
