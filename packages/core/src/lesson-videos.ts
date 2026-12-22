import type { FileStorage } from "./file-storage";
import { isSafeKey, r2Client, r2Config, r2FileHeaders, r2PublicBase } from "./r2";

/**
 * Lesson videos from the Library, for members only (docs/COURSES.md "Private lesson videos").
 *
 * A Library video lives in public storage (Supabase's "media" bucket, or R2's public bucket) so pages can show it. A
 * lesson that links one would hand that public address to every member, and anyone with it could download a paid
 * video. So the portal never shows it: once the member's signed session is checked and app.student_lesson (or
 * app.student_course_preview) returned the lesson, the server gives a signed link (LESSON_VIDEO_SECONDS) to a private
 * copy of the file, one link per lesson open. Seeking and replaying use that same link, so the video loads as before.
 *
 * The private copy is made the first time the lesson opens (videos already on lessons included), inside the same
 * storage: Supabase's private "library" bucket, or R2's private bucket, at `<account>/course-videos/<rest of path>`.
 * Only the account's own Library files are copied (the path's first folder is the lesson's account). The server's
 * keys are used only here, after those checks (CLAUDE.md "Files in Storage").
 */

/** How long a lesson video link lasts: a long lesson watched with pauses still plays to the end. */
export const LESSON_VIDEO_SECONDS = 4 * 60 * 60;

const BIG_COPY_BYTES = 4 * 1024 ** 3;

/** A lesson video that is a Library file in public storage. */
export type LibraryVideo = { storage: FileStorage; path: string };

const VIDEO_PATH = /\.(mp4|m4v|mov|webm)$/i;
const SUB = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decodePath = (p: string): string | null => {
  try {
    return p.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
};

/**
 * The Library file behind a lesson's video link, when it's this account's own video in public storage: Supabase's
 * `<supabase>/storage/v1/object/public/media/<path>` or R2's `<public url>/<path>`. Null for anything else (YouTube,
 * Vimeo, other sites, another account's file), which the portal shows as it is.
 */
export function libraryVideoOf(raw: string | null | undefined, subAccountId: string, env: Record<string, string | undefined> = process.env): LibraryVideo | null {
  if (!raw || !SUB.test(subAccountId)) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.hostname !== "localhost") return null;
  const own = (path: string | null, storage: FileStorage): LibraryVideo | null =>
    path && isSafeKey(path) && VIDEO_PATH.test(path) && path.split("/")[0]!.toLowerCase() === subAccountId.toLowerCase() && path.split("/").length >= 2 ? { storage, path } : null;
  const supabase = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  if (supabase) {
    try {
      const base = new URL(supabase);
      const prefix = `${base.pathname.replace(/\/+$/, "")}/storage/v1/object/public/media/`;
      if (u.host === base.host && u.pathname.startsWith(prefix)) return own(decodePath(u.pathname.slice(prefix.length)), "supabase");
    } catch {
      // A malformed setting: not a Supabase address.
    }
  }
  const r2 = r2PublicBase(env);
  if (r2) {
    try {
      const base = new URL(r2);
      const prefix = `${base.pathname.replace(/\/+$/, "")}/`;
      if (u.host === base.host && u.pathname.startsWith(prefix)) return own(decodePath(u.pathname.slice(prefix.length)), "r2");
    } catch {
      // Not an R2 address.
    }
  }
  return null;
}

/** Where a Library video's private copy is kept (the same storage, the private bucket). */
export function privateVideoPath(path: string): string {
  const [sub, ...rest] = path.split("/");
  return `${sub}/course-videos/${rest.join("/")}`;
}

// Private copies this server already knows are there (paths are named by their content, so a copy never goes stale).
const KNOWN = new Set<string>();
const remember = (key: string) => {
  if (KNOWN.size > 5000) KNOWN.clear();
  KNOWN.add(key);
};

/**
 * What the portal plays for a lesson's video: a signed link to the private copy of a Library video (made first if it
 * isn't there yet), or the link as it is for any other video. Null when a Library video can't be served privately
 * (storage not set up, or the copy failed): the portal then shows no video rather than the public address.
 * Call only after the member's own read of the lesson (app.student_lesson / app.student_course_preview) returned it.
 */
export async function lessonVideoLink(subAccountId: string, raw: string | null | undefined, env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): Promise<string | null> {
  if (!raw) return null;
  const file = libraryVideoOf(raw, subAccountId, env);
  if (!file) return raw;
  const priv = privateVideoPath(file.path);
  try {
    if (file.storage === "r2") {
      const cfg = r2Config(env);
      if (!cfg) return null;
      const r2 = r2Client(cfg, f);
      const key = `r2:${priv}`;
      if (!KNOWN.has(key)) {
        if (!(await r2.head("library", priv))) {
          const head = await r2.head("media", file.path);
          // One copy takes at most 5 GB (S3's rule); a bigger video is copied in parts, inside R2.
          if (head && head.size > BIG_COPY_BYTES) await r2.copyBig("media", file.path, "library", priv, head.size, r2FileHeaders(head.type));
          else await r2.copy("media", file.path, "library", priv);
        }
        remember(key);
      }
      return await r2.presignGet("library", priv, LESSON_VIDEO_SECONDS);
    }
    const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
    const secret = env.SUPABASE_SECRET_KEY ?? "";
    if (!base || !secret) return null;
    const headers = { apikey: secret, authorization: `Bearer ${secret}`, "content-type": "application/json" };
    const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
    const sign = async () => {
      const res = await f(`${base}/storage/v1/object/sign/library/${enc(priv)}`, { method: "POST", headers, body: JSON.stringify({ expiresIn: LESSON_VIDEO_SECONDS }), signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return (await res.body?.cancel().catch(() => undefined), null);
      const { signedURL } = (await res.json()) as { signedURL?: string };
      return signedURL ? `${base}/storage/v1${signedURL}` : null;
    };
    // Signing a file that isn't there fails, so the common case (copy made) costs one call.
    const signed = await sign();
    if (signed) return signed;
    const copy = await f(`${base}/storage/v1/object/copy`, {
      method: "POST",
      headers,
      body: JSON.stringify({ bucketId: "media", sourceKey: file.path, destinationBucket: "library", destinationKey: priv }),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await copy.text();
    // Another open may have made it meanwhile ("already exists"): sign it anyway.
    if (!copy.ok && !/exists|duplicate/i.test(text)) throw new Error(`Storage copy failed (${copy.status})`);
    return await sign();
  } catch (e) {
    console.error("lesson video", (e as Error).message);
    return null;
  }
}
