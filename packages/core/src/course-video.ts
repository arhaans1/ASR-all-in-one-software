/** Browser-safe: turns a lesson's video link into something we can embed safely. */
export type VideoEmbed = { kind: "iframe"; src: string; provider: string } | { kind: "video"; src: string } | { kind: "link"; href: string };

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
  if (host === "drive.google.com") {
    const v = id(/^\/file\/d\/([\w-]{10,})/, u.pathname);
    if (v) return { kind: "iframe", provider: "Google Drive", src: `https://drive.google.com/file/d/${v}/preview` };
  }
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
