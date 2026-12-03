"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** The portal's tab row: on phones it scrolls sideways, so bring the open tab into view. */
export function TabRow({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current;
    const on = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
  }, []);
  return (
    <nav ref={ref} aria-label="Portal" className={className}>
      {children}
    </nav>
  );
}
