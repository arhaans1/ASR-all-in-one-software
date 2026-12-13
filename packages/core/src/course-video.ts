/** Browser-safe: turns a lesson's video link into something we can embed safely. */
export type VideoEmbed =
  | { kind: "iframe"; src: string; provider: string }
  /** A video file the browser plays itself. `fallback`: a provider's own player to switch to if the file won't play. */
  | { kind: "video"; src: string; provider?: string; fallback?: string }
  | { kind: "link"; href: string };

/**
 * The file id of a Google Drive file link: drive.google.com/file/d/ID/view (or /preview, /edit, /u/0/…),
 * drive.google.com/open?id=ID, drive.google.com/uc?id=ID, docs.google.com/file/d/ID and
 * drive.usercontent.google.com/download?id=ID. Folders and Docs/Sheets links give null.
 */
export function driveFileId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== "drive.google.com" && host !== "docs.google.com" && host !== "drive.usercontent.google.com") return null;
  const fromPath = /^\/file\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(u.pathname)?.[1];
  const fromQuery = host === "docs.google.com" ? null : /^\/(?:open|uc|download)\/?$/.test(u.pathname) ? u.searchParams.get("id") : null;
  const id = fromPath ?? fromQuery;
  return id && /^[\w-]{10,100}$/.test(id) ? id : null;
}

/**
 * Any Google Drive link (a file, a folder or a download link). Paid VSLs and webinars don't take these any more
 * (docs/FUNNELS.md "Videos for VSLs and webinars"): Google throttles popular files ("too many users have viewed or
 * downloaded this file"), so viewers get stuck. Course lessons and page videos still do.
 */
export function isGoogleDriveLink(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const host = new URL(raw.trim()).hostname.toLowerCase();
    return host === "drive.google.com" || host === "drive.usercontent.google.com" || (host === "docs.google.com" && /^\/file\//.test(new URL(raw.trim()).pathname));
  } catch {
    return false;
  }
}

/** Why a new Google Drive link is refused for a VSL or webinar video, and what to use instead. */
export const NO_DRIVE_VIDEO =
  "Google Drive videos aren't supported for VSLs and webinars: Google limits how often a file can be played, so viewers get stuck. Upload the video to the Library, or use a YouTube (unlisted) or Vimeo link.";

/**
 * A public Drive file streamed straight from Google into the browser's own video player (no Drive frame, no
 * pop-out button, no outbound link). `confirm=t` skips Drive's "can't scan this large file for viruses" page.
 * The file must be shared as "Anyone with the link".
 */
export const driveVideoSrc = (id: string) => `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
/** Drive's own embedded player, used when the file can't be streamed (not public, or Google's download limit). */
export const drivePreviewSrc = (id: string) => `https://drive.google.com/file/d/${id}/preview`;

export function videoEmbed(raw: string | null | undefined): VideoEmbed | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, "");
  const id = (re: RegExp, s: string) => s.match(re)?.[1];
  if (host === "youtu.be") {
    const v = id(/^\/([\w-]{6,})/, u.pathname);
    if (v) return { kind: "iframe", provider: "YouTube", src: `https://www.youtube-nocookie.com/embed/${v}?rel=0` };
  }
  if (host === "youtube.com" || host === "m.youtube.com") {
    const v = u.searchParams.get("v") ?? id(/^\/(?:embed|shorts|live)\/([\w-]{6,})/, u.pathname);
    if (v && /^[\w-]+$/.test(v)) return { kind: "iframe", provider: "YouTube", src: `https://www.youtube-nocookie.com/embed/${v}?rel=0` };
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const v = id(/\/(?:video\/)?(\d{5,})/, u.pathname);
    const h = u.searchParams.get("h") ?? id(/\/\d{5,}\/([0-9a-f]{6,})/, u.pathname);
    if (v) return { kind: "iframe", provider: "Vimeo", src: `https://player.vimeo.com/video/${v}${h ? `?h=${h}` : ""}` };
  }
  if (host === "loom.com") {
    const v = id(/^\/(?:share|embed)\/([0-9a-f]{16,})/, u.pathname);
    if (v) return { kind: "iframe", provider: "Loom", src: `https://www.loom.com/embed/${v}` };
  }
  if (host === "iframe.mediadelivery.net" || host === "player.mediadelivery.net") {
    const m = u.pathname.match(/^\/(?:embed|play)\/(\d+)\/([0-9a-f-]{36})/);
    if (m) return { kind: "iframe", provider: "Bunny", src: `https://iframe.mediadelivery.net/embed/${m[1]}/${m[2]}` };
  }
  const drive = driveFileId(raw);
  if (drive) return { kind: "video", provider: "Google Drive", src: driveVideoSrc(drive), fallback: drivePreviewSrc(drive) };
  if (/\.(mp4|m4v|mov|webm|m3u8)$/i.test(u.pathname)) return { kind: "video", src: u.toString() };
  return { kind: "link", href: u.toString() };
}

/**
 * One tick of a video file kept "live" (evergreen webinars): where the session clock says it should be (`want`, seconds;
 * null for a live webinar, which just plays on) against where it is. `end` once the session is past the video's end,
 * `seekTo` when it drifted more than `drift` seconds (a slow connection, or someone pausing from the keyboard or
 * lock screen), and `play` when it's paused: a live session can't be paused.
 */
export function liveVideoStep(v: { time: number; want: number | null; duration: number; paused: boolean }, drift = 3, endGuard = 0.6): { end: boolean; seekTo: number | null; play: boolean } {
  const known = Number.isFinite(v.duration) && v.duration > 0;
  if (v.want !== null && known && v.want >= v.duration - endGuard) return { end: true, seekTo: null, play: false };
  const seekTo = v.want !== null && Number.isFinite(v.want) && Math.abs(v.time - v.want) > drift ? Math.max(0, v.want) : null;
  return { end: false, seekTo, play: v.paused };
}

/** The video id of a YouTube link (watch, youtu.be, shorts, live, embed), or null. */
export function youtubeId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.replace(/^(www|m)\./, "");
    const id =
      host === "youtu.be"
        ? u.pathname.slice(1).split("/")[0]
        : host === "youtube.com" || host === "youtube-nocookie.com"
          ? (u.searchParams.get("v") ?? u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/)?.[1])
          : null;
    return id && /^[\w-]{6,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Players that tell us when the video ends (YouTube, video files): the ones "Lessons with a video" completion can follow. */
export function videoEndTrackable(raw: string | null | undefined): boolean {
  return !!youtubeId(raw) || videoEmbed(raw ?? "")?.kind === "video";
}

/** A YouTube video's own thumbnail (480×360, every video has one): "Use the video's thumbnail" (docs/COURSES.md "Lesson thumbnails"). */
export function youtubeThumbnail(raw: string | null | undefined): string | null {
  const id = youtubeId(raw);
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
}

/** A Vimeo link (vimeo.com/<id>, player.vimeo.com/video/<id>): its thumbnail comes from Vimeo's oEmbed. */
export function isVimeoLink(raw: string | null | undefined): boolean {
  try {
    const u = new URL((raw ?? "").trim());
    return u.protocol === "https:" && /^(www\.|player\.)?vimeo\.com$/.test(u.hostname) && /\/\d+/.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * A Vimeo video's thumbnail from its public oEmbed (no key), or null: private videos, a timeout or anything that isn't an
 * https image on Vimeo's own image host. Server side only (the caller checks the person first).
 */
export async function vimeoThumbnail(raw: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  if (!isVimeoLink(raw)) return null;
  try {
    const res = await fetchFn(`https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(raw.trim())}`, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!res.ok) return null;
    const data = (await res.json()) as { thumbnail_url?: unknown };
    const url = typeof data.thumbnail_url === "string" ? data.thumbnail_url : "";
    return /^https:\/\/i\.vimeocdn\.com\/[^\s"<>]{1,900}$/.test(url) ? url : null;
  } catch {
    return null;
  }
}

/**
 * A live webinar's "YouTube live link": the host's own stream, pasted from YouTube Studio (no YouTube sign-in or
 * permission: the app never asks Google for YouTube access). Watch, /live/ and youtu.be links (and embed / shorts);
 * the watch page plays it in the wrapped player. Never a channel page.
 */
export const YOUTUBE_LIVE_LINK_HELP = "Paste the YouTube link of the stream itself: youtube.com/watch?v=…, youtube.com/live/… or youtu.be/…";

/** Why a link can't be a live webinar's YouTube live link, or null when it can (empty is fine: not set yet). */
export function youtubeLiveLinkError(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (youtubeId(v)) return null;
  if (/^https?:\/\/(www\.|m\.)?youtube\.com\/(@|channel\/|c\/|user\/)/i.test(v))
    return "That's your channel's page, not the stream. In YouTube Studio open the stream, click Share and copy its link (youtube.com/live/… or youtu.be/…).";
  return `That isn't a YouTube live link. ${YOUTUBE_LIVE_LINK_HELP}.`;
}

/** The short watch link for a YouTube video id (what the MCP tools hand back). */
export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
