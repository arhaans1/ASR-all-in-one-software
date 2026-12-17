"use client";

import { useEffect, useRef } from "react";

/**
 * The team's own HTML and CSS on an Upgrade page (cleaned on save: no scripts, forms or frames; upgrade-page-html.ts),
 * drawn in a shadow root so its CSS can't restyle the portal. Links to a page of the portal ("/learning") go to this
 * portal's address.
 */
export function CustomHtml({ html, css, base }: { html: string; css: string | null; base: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.innerHTML = `<style>:host{display:block;color:inherit;font:inherit}img{max-width:100%;height:auto}${css ?? ""}</style>${html}`;
    root.querySelectorAll<HTMLAnchorElement>('a[href^="/"]').forEach((a) => {
      const href = a.getAttribute("href")!;
      if (!href.startsWith("//") && !href.startsWith(`${base}/`)) a.setAttribute("href", `${base}${href}`);
    });
  }, [html, css, base]);
  return <div ref={ref} data-upgrade-custom />;
}
