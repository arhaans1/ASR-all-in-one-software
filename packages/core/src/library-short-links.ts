/**
 * Short links to Library files (docs/ONBOARDING-REVAMP.md §4 "Short links"): "Copy link" gives /f/<code>, which opens the
 * file without signing in (for sending on WhatsApp). One code per file, made the first time someone who can read the
 * file copies its link (as them: row-level security), then reused. The public route finds the file with
 * app.library_short_link (signed out, only live files) and sends the visitor on: to the public address of an image or
 * video, or to a fresh 10-minute signed link for a private document, made on every visit so the short link keeps working.
 */
import { mediaAssets, mediaShortLinks, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { opensInline, withExtension } from "./file-types";
import { mediaFileUrl, type FileStorage } from "./file-storage";
import { fileStore } from "./media-import";

/** Lowercase letters and digits without the look-alikes (i, l, o, u): 32 characters, so 8 make 40 random bits. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const SHORT_CODE_LENGTH = 8;
/** A short link's code as the route accepts it (the database checks the same). */
export const SHORT_CODE = /^[0-9a-z]{8}$/;

/** A new random code (crypto random; 256 is a multiple of 32, so every character is equally likely). */
export function newShortCode(bytes: (n: number) => Uint8Array = randomBytes): string {
  return Array.from(bytes(SHORT_CODE_LENGTH), (b) => ALPHABET[b % ALPHABET.length]).join("");
}

/**
 * The code of a Library file's short link, made now if it has none. Null when the person can't see the file (row-level
 * security) or it's archived. Runs as the person.
 */
export async function libraryShortCode(tx: UserTx, subAccountId: string, fileId: string, userId: string, code: () => string = newShortCode): Promise<string | null> {
  const existing = async () => {
    const [row] = await tx
      .select({ code: mediaShortLinks.code })
      .from(mediaShortLinks)
      .where(and(eq(mediaShortLinks.mediaAssetId, fileId), eq(mediaShortLinks.subAccountId, subAccountId)))
      .limit(1);
    return row?.code ?? null;
  };
  const [file] = await tx
    .select({ id: mediaAssets.id, agencyId: mediaAssets.agencyId })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, fileId), eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.deletedAt)))
    .limit(1);
  if (!file) return null;
  const had = await existing();
  if (had) return had;
  // A clash (the same code for another file, or someone else making this file's code at the same moment) inserts
  // nothing; then this file's code, if it has one now, or another try.
  for (let i = 0; i < 5; i++) {
    const [made] = await tx
      .insert(mediaShortLinks)
      .values({ code: code(), mediaAssetId: file.id, agencyId: file.agencyId, subAccountId, createdBy: userId })
      .onConflictDoNothing()
      .returning({ code: mediaShortLinks.code });
    if (made) return made.code;
    const now = await existing();
    if (now) return now;
  }
  throw new Error("Couldn't make a short link");
}

export type ShortLinkFile = { bucket: "media" | "library"; storage: FileStorage; path: string; mime: string; name: string };

/** The live file behind a short link's code (signed out: app.library_short_link), or null. */
export async function findShortLinkFile(tx: UserTx, code: string): Promise<ShortLinkFile | null> {
  if (!SHORT_CODE.test(code)) return null;
  const rows = await tx.execute<{ bucket: string; storage: string; path: string; mime: string; name: string }>(sql`select * from app.library_short_link(${code})`);
  const row = rows[0];
  if (!row) return null;
  return { bucket: row.bucket === "library" ? "library" : "media", storage: row.storage === "r2" ? "r2" : "supabase", path: row.path, mime: row.mime, name: row.name };
}

/** How long the link a short link sends a private document's visitor to works. */
export const SHORT_LINK_SIGNED_SECONDS = 600;

/**
 * Where a short link sends its visitor: an image's or video's public address, or a fresh signed link (10 minutes) that
 * opens a private PDF or recording in the browser and downloads anything else. Signed with the server's key, only for a file app.library_short_link found.
 */
export async function shortLinkTarget(file: ShortLinkFile, store: (kind: "library", storage: FileStorage) => { signedUrl(path: string, seconds: number, download?: string): Promise<string> } = fileStore): Promise<string> {
  if (file.bucket === "media") return mediaFileUrl({ path: file.path, storage: file.storage });
  // Only types a browser may open in place do; anything else (HTML, SVG, code, archives…) downloads.
  return store("library", file.storage).signedUrl(file.path, SHORT_LINK_SIGNED_SECONDS, opensInline(file.mime) ? undefined : withExtension(file.name, file.mime));
}
