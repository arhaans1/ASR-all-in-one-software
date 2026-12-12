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
  if (/\.(mp4|webm|m3u8)$/i.test(u.pathname)) return { kind: "video", src: u.toString() };
  return { kind: "link", href: u.toString() };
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
