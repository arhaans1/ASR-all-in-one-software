import { createElement, type ComponentType } from "react";
import { useEffect, useState } from "react";

/**
 * next/dynamic for the light section pages (scripts/build-form-lite.mjs swaps it in; the build gives each call an id).
 * The server loads every lazy part before rendering and notes which ones the page showed; the browser loads those
 * before taking over the server's HTML (entry.tsx), so the markup matches, and the rest only when they first show.
 */
type Loaded = ComponentType<Record<string, unknown>>;
type Loader = () => Promise<Loaded | { default: Loaded }>;

const loaders = new Map<string, Loader>();
const loaded = new Map<string, Loaded>();
let shown: Set<string> | null = null;

const settle = async (id: string) => {
  const m = await loaders.get(id)!();
  const c = typeof m === "function" ? m : (m as { default: Loaded }).default;
  loaded.set(id, c);
  return c;
};

/** Loads these lazy parts (every one, without ids). */
export async function preloadDynamic(ids?: string[]): Promise<void> {
  await Promise.all([...loaders.keys()].filter((id) => !ids || ids.includes(id)).map((id) => settle(id).catch(() => undefined)));
}

/** Notes the lazy parts `render` shows (the server's render). */
export function collectDynamic<T>(render: () => T): { result: T; ids: string[] } {
  shown = new Set();
  try {
    const result = render();
    return { result, ids: [...shown] };
  } finally {
    shown = null;
  }
}

export default function dynamic(id: string, loader: Loader, options?: { ssr?: boolean; loading?: ComponentType }) {
  loaders.set(id, loader);
  const clientOnly = options?.ssr === false;
  return function Dynamic(props: Record<string, unknown>) {
    const [mounted, setMounted] = useState(!clientOnly);
    const [Component, setComponent] = useState<Loaded | undefined>(() => (clientOnly ? undefined : loaded.get(id)));
    useEffect(() => {
      setMounted(true);
      if (Component) return;
      let live = true;
      void settle(id).then((c) => live && setComponent(() => c));
      return () => {
        live = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    if (!mounted || !Component) return options?.loading ? createElement(options.loading) : null;
    shown?.add(id);
    return createElement(Component, props);
  };
}
