/**
 * Short links to Library images and videos (docs/ONBOARDING-REVAMP.md §4 "Short links"): "Copy link" gives /f/<code>,
 * which sends the visitor on to the file's public address (for sending on WhatsApp). One code per file, made the first
 * time someone who can read the file copies its link (as them: row-level security), then reused. Private documents have
 * a public link that's turned on and off instead (library-public-links.ts); codes copied for documents before that keep
 * working until the document's public link is turned off.
 */
import { mediaAssets, mediaShortLinks, type UserTx } from "@asr/db";
import { and, eq, isNull } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { UserFacingError } from "./errors";
import type { FileStorage } from "./file-storage";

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
 * The code of a Library image's or video's short link, made now if it has none. Null when the person can't see the file (row-level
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
    .select({ id: mediaAssets.id, agencyId: mediaAssets.agencyId, bucket: mediaAssets.bucket })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, fileId), eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.deletedAt)))
    .limit(1);
  if (!file) return null;
  if (file.bucket !== "media") throw new UserFacingError("This file is private. Turn on its public link to share it.");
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

/** How long the storage link a private document's visitor may be sent on to works. */
export const SHORT_LINK_SIGNED_SECONDS = 600;
