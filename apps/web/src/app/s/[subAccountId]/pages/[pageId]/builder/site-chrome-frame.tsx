"use client";

import type { ResolvedSiteChrome } from "@asr/core";
import { SiteFooter, SiteHeader } from "@/components/site-chrome-view";

/**
 * The website's header menu or footer on the builder's canvas, so a page of a website looks as it will when published.
 * Read-only: the menu and footer belong to the website (Websites → the site → Menu and footer), shared by all its pages.
 * Its links don't navigate, and drops on it go to the start (header) or end (footer) of the page.
 */
export function SiteChromeFrame({ part, chrome, editHref }: { part: "header" | "footer"; chrome: ResolvedSiteChrome; editHref: string }) {
  return (
    <div data-builder-site={part} style={{ position: "relative" }}>
      <div style={{ pointerEvents: "none" }}>{part === "header" ? <SiteHeader chrome={chrome} /> : <SiteFooter chrome={chrome} />}</div>
      <div data-builder-ui style={{ position: "absolute", right: 8, [part === "header" ? "bottom" : "top"]: -11, zIndex: 41 }}>
        <a
          href={editHref}
          target="_blank"
          rel="noreferrer"
          title={`The ${part === "header" ? "menu" : "footer"} of the website “${chrome.name}”, shared by its pages`}
          style={{ display: "inline-block", background: "#475569", color: "#fff", font: "600 11px/20px system-ui,sans-serif", padding: "0 8px", borderRadius: 10, textDecoration: "none", whiteSpace: "nowrap" }}
        >
          Website {part === "header" ? "menu" : "footer"} · Edit
        </a>
      </div>
    </div>
  );
}
