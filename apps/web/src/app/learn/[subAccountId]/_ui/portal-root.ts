"use client";

import { useCallback, useState } from "react";

/**
 * Menus and sheets render in a portal at the end of <body>, outside the portal's theme wrapper, so they'd miss its dark
 * colours. This finds the wrapper ([data-portal-theme]) from the element the callback ref is on, to portal into instead.
 */
export function usePortalRoot() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => setRoot((el?.closest("[data-portal-theme]") as HTMLElement | null) ?? null), []);
  return [root, ref] as const;
}
