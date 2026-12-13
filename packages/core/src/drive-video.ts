import { driveVideoSrc, isGoogleDriveLink, NO_DRIVE_VIDEO } from "./course-video";
import { UserFacingError } from "./errors";

/**
 * Refuses a Google Drive link as a paid VSL or webinar video unless it's the one already saved (`kept`): existing Drive
 * videos keep playing and can be saved unchanged, flagged in the editor until they're replaced.
 */
export function assertNoNewDriveVideo(url: string | null | undefined, kept: Iterable<string | null | undefined> = []) {
  const next = url?.trim();
  if (!next || !isGoogleDriveLink(next)) return;
  for (const k of kept) if (k?.trim() === next) return;
  throw new UserFacingError(NO_DRIVE_VIDEO);
}

/**
 * Whether a Google Drive video link will play in the app's own player (course lessons, VSLs, page videos, webinars),
 * for the hint under video link fields. Asks Google for the file's first byte, as a viewer's browser would.
 * - ok: public and a video (`name`, `size`; `mov` when it's a .mov, which some browsers can't play).
 * - private: Google asks for a sign-in: the file isn't shared as "Anyone with the link".
 * - not_video: the file is something else (a PDF, an image, a folder…).
 * - limited: Google is refusing downloads for now ("too many users have viewed or downloaded this file"). Viewers
 *   get Drive's own player until it clears (usually within 24 hours).
 * - missing: no such file. unknown: Google didn't answer clearly.
 */
export type DriveVideoCheck =
  | { status: "ok"; name: string | null; size: number | null; mov: boolean }
  | { status: "private" | "not_video" | "limited" | "missing" | "unknown" };

export async function checkDriveVideo(id: string, fetchImpl: typeof fetch = fetch): Promise<DriveVideoCheck> {
  if (!/^[\w-]{10,100}$/.test(id)) return { status: "missing" };
  let res: Response;
  try {
    res = await fetchImpl(driveVideoSrc(id), { headers: { range: "bytes=0-0" }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  } catch {
    return { status: "unknown" };
  }
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  const disposition = res.headers.get("content-disposition") ?? "";
  const done = async (v: DriveVideoCheck): Promise<DriveVideoCheck> => {
    await res.body?.cancel().catch(() => undefined);
    return v;
  };
  if (res.status >= 300 && res.status < 400) {
    const to = res.headers.get("location") ?? "";
    return done({ status: /accounts\.google\.com|ServiceLogin/i.test(to) ? "private" : "unknown" });
  }
  if (res.status === 404) return done({ status: "missing" });
  if (res.status === 429) return done({ status: "limited" });
  if (type.includes("text/html")) {
    const page = (await res.text().catch(() => "")).slice(0, 200_000);
    if (/too many users have viewed or downloaded|download quota|quota (has been )?exceeded/i.test(page)) return { status: "limited" };
    if (/file (does not exist|not found)/i.test(page)) return { status: "missing" };
    return { status: "private" };
  }
  if (res.status === 403) return done({ status: "private" });
  if (res.status !== 200 && res.status !== 206) return done({ status: "unknown" });
  const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  let name: string | null = null;
  try {
    name = named ? decodeURIComponent(named).trim().slice(0, 200) : null;
  } catch {
    name = named ?? null;
  }
  const isVideo = type.startsWith("video/") || /\.(mp4|m4v|mov|webm|mkv)$/i.test(name ?? "");
  if (!isVideo) return done({ status: "not_video" });
  const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? (res.status === 200 ? res.headers.get("content-length") : NaN));
  return done({ status: "ok", name, size: Number.isFinite(total) && total > 0 ? total : null, mov: type === "video/quicktime" || /\.mov$/i.test(name ?? "") });
}
