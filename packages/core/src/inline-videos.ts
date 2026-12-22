/**
 * Vimeo and YouTube frames in custom HTML, made to play right on the page (docs/CUSTOM-PAGES.md "Videos"), whoever wrote
 * them: a watch / share link as the frame's src (those sites refuse to be framed) becomes the player's address, YouTube
 * plays inline on iPhones (`playsinline=1`), the frame may go full screen and autoplay, and the player gets the page's
 * origin as referrer (YouTube shows "Error 153" without one). Only <iframe> tags in the markup change: scripts, styles,
 * comments and every other frame stay as written. Browser-safe, and without imports: it's in the light pages' script
 * (a module shared with it would be split off and cost every page).
 */
export function inlineVideos(html: string): string {
  if (!/youtu|vimeo/i.test(html)) return html;
  return html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b[\s\S]*?<\/\1\s*>|<iframe\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi, (tag) => (/^<iframe/i.test(tag) ? videoFrame(tag) : tag));
}

const ATTR = /(\s)([a-z][\w:-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/gi;
const ALLOW = ["autoplay", "fullscreen", "encrypted-media", "picture-in-picture"];

function videoFrame(tag: string): string {
  const attrs = new Map<string, string>();
  for (const m of tag.slice("<iframe".length).matchAll(ATTR)) {
    const name = m[2]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, (m[3] ?? "").replace(/^(["'])([\s\S]*)\1$/, "$2"));
  }
  const src = playerSrc(attrs.get("src"));
  if (!src || attrs.has("srcdoc")) return tag;
  const set = (name: string, value: string) => {
    const has = attrs.has(name);
    const text = value ? `${name}="${value.replace(/"/g, "&quot;")}"` : name;
    let done = false;
    if (has) tag = tag.replace(ATTR, (all, space: string, n: string) => (!done && n.toLowerCase() === name ? ((done = true), `${space}${text}`) : all));
    else tag = tag.replace(/^<iframe/i, (t) => `${t} ${text}`);
  };
  if (src !== attrs.get("src")) set("src", src);
  const allow = attrs.get("allow") ?? "";
  const missing = ALLOW.filter((a) => !new RegExp(`(?:^|;)\\s*${a}\\b`, "i").test(allow));
  if (missing.length) set("allow", [allow.replace(/[;\s]+$/, ""), ...missing].filter(Boolean).join("; "));
  if (!attrs.has("allowfullscreen")) set("allowfullscreen", "");
  if (!attrs.has("referrerpolicy") || /^(?:no-referrer|same-origin)$/i.test(attrs.get("referrerpolicy")!)) set("referrerpolicy", "strict-origin-when-cross-origin");
  return tag;
}

/** The player's address for a frame's src (escaped as in the attribute), or null when it isn't a YouTube / Vimeo video. */
function playerSrc(raw: string | undefined): string | null {
  const plain = (raw ?? "").trim().replace(/&amp;/gi, "&").replace(/^\/\//, "https://").replace(/^http:/i, "https:");
  let u: URL;
  try {
    u = new URL(plain);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(?:www|m)\./, "");
  const youtube = /^(?:youtube(?:-nocookie)?\.com|youtu\.be)$/.test(host);
  if (!youtube && !/^(?:player\.)?vimeo\.com$/.test(host)) return null;
  // Already the player (playlists and live embeds included): only what's missing is added.
  if (youtube ? !/^\/embed\//.test(u.pathname) : host !== "player.vimeo.com") {
    const player = youtube ? youtubePlayer(u) : vimeoPlayer(u);
    if (!player) return null;
    u = new URL(player);
  }
  if (youtube && u.searchParams.get("playsinline") !== "1") u.searchParams.set("playsinline", "1");
  else if (u.href === new URL(plain).href) return raw!.trim().startsWith("http:") ? plain.replace(/&/g, "&amp;") : raw!;
  return u.href.replace(/&/g, "&amp;");
}

function youtubePlayer(u: URL): string | null {
  const id = /youtu\.be$/i.test(u.hostname) ? /^\/([\w-]{6,})/.exec(u.pathname)?.[1] : (u.searchParams.get("v") ?? /^\/(?:shorts|live)\/([\w-]{6,})/.exec(u.pathname)?.[1]);
  if (!id || !/^[\w-]+$/.test(id)) return null;
  const start = /^(\d+)s?$/.exec(u.searchParams.get("t") ?? u.searchParams.get("start") ?? "")?.[1];
  return `https://www.youtube-nocookie.com/embed/${id}?rel=0${start ? `&start=${start}` : ""}`;
}

/** An unlisted video's code comes along: vimeo.com/<id>/<code> → ?h=<code>. */
function vimeoPlayer(u: URL): string | null {
  const m = /^\/(?:[\w-]+\/)*?(\d{5,})(?:\/([0-9a-f]{6,}))?\/?$/.exec(u.pathname);
  const h = u.searchParams.get("h") ?? m?.[2];
  return m ? `https://player.vimeo.com/video/${m[1]}${h && /^\w+$/.test(h) ? `?h=${h}` : ""}` : null;
}
