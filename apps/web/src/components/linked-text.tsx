import { textParts } from "@asr/core/post-links";
import { createElement, type CSSProperties } from "react";

/**
 * Text people wrote (community posts and comments, lesson comments, member chat, event descriptions) with its web
 * addresses as links that open in a new tab. Line breaks stay. `rel` marks them as user content (nofollow ugc).
 * Never use inside another link: the feed's post cards are links, so they show plain text.
 */
export function LinkedText({ text, as = "p", className, linkClassName, style }: { text: string; as?: "p" | "div" | "dd" | "span"; className?: string; linkClassName?: string; style?: CSSProperties }) {
  return createElement(
    as,
    { className, style },
    textParts(text).map((p, i) =>
      "href" in p ? (
        <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow ugc" className={linkClassName ?? "font-medium underline underline-offset-2 [overflow-wrap:anywhere] hover:opacity-80"}>
          {p.text}
        </a>
      ) : (
        p.text
      ),
    ),
  );
}
