import { videoEmbed } from "./course-video";

/**
 * Browser-safe: links in what members and the team write (community posts and comments, lesson comments, member
 * chat, event descriptions). Text stays plain text; only http(s) addresses (and www. ones) become links, and the
 * first YouTube, Vimeo, Loom or Bunny link of a post plays under it (docs/COMMUNITY.md "Links and videos in posts").
 */
export type TextPart = { text: string } | { text: string; href: string };

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
/** Characters a sentence puts after an address that aren't part of it. */
const TRAILING = /[.,;:!?'"*_~]+$/;

/** Trims sentence punctuation and an unmatched closing bracket off the end of a found address. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const before = url;
    url = url.replace(TRAILING, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
      if (url.endsWith(close) && url.split(open).length < url.split(close).length) url = url.slice(0, -1);
    }
    if (url === before) return url;
  }
}

/** The link an address in text points to: https for a bare www. address; null for anything that isn't a web address. */
export function linkHref(raw: string): string | null {
  const withScheme = /^www\./i.test(raw) ? `https://${raw}` : raw;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Text split into plain runs and links, in order. Joining every part's text gives the text back unchanged. */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    const url = trimUrl(m[0]);
    const href = url.length > 4 ? linkHref(url) : null;
    if (!href) continue;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ text: url, href });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Every link in the text, in order. */
export function textLinks(text: string | null | undefined): string[] {
  return textParts(text ?? "").flatMap((p) => ("href" in p ? [p.href] : []));
}

/**
 * The first link in the text that plays in an embedded player (YouTube, Vimeo, Loom, Bunny): the video shown under a
 * post. Video files and Drive links stay links: anyone could post one, and they play in the browser's own player.
 */
export function firstVideoLink(text: string | null | undefined): { url: string; provider: string } | null {
  for (const href of textLinks(text)) {
    const e = videoEmbed(href);
    if (e?.kind === "iframe") return { url: href, provider: e.provider };
  }
  return null;
}
