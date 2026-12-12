import { mediaAssets, type UserTx } from "@asr/db";
import { and, desc, inArray, isNull, or, eq } from "drizzle-orm";
import { z } from "zod";
import { MEDIA_BUCKET } from "./ai-gen/images";
import { zonedTimeToUtc } from "./availability";
import { UserFacingError } from "./errors";
import { createSocialPost, type SocialSaveAction } from "./social";
import { r2PublicBase } from "./r2";
import { SOCIAL_MAX_MEDIA } from "./social-client";

/** Most rows one CSV upload may add (docs/SOCIAL.md "Bulk upload (CSV)"). */
export const SOCIAL_IMPORT_MAX_ROWS = 100;

/**
 * One CSV row: the date and time are in the account's time zone. `media` names files in the account's media library
 * (their file names, or their links), separated by ";" or "|".
 */
export type SocialImportRow = { date: string; time: string; text: string; firstComment?: string | null; media?: string | null };

export type SocialImportResult = { created: number; problems: { row: number; message: string }[] };

const importInput = z.object({
  rows: z.array(z.object({ date: z.string().max(40), time: z.string().max(40), text: z.string().max(5000), firstComment: z.string().max(2200).nullable().optional(), media: z.string().max(5000).nullable().optional() })).min(1, "The file has no posts.").max(SOCIAL_IMPORT_MAX_ROWS, `Upload up to ${SOCIAL_IMPORT_MAX_ROWS} posts at a time.`),
  accountIds: z.array(z.string().uuid()).max(30),
  action: z.enum(["draft", "approval", "schedule"]),
});

/** "2026-12-25", "25/12/2026" or "25-12-2026" (day first, as in India) → "2026-12-25"; null if it isn't a real date. */
export function parseImportDate(value: string): string | null {
  const v = value.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "18:30", "6:30 pm", "6 PM", "06:30:00" → "18:30"; null if it isn't a time. */
export function parseImportTime(value: string): string | null {
  const match = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap]\.?m\.?)?$/i.exec(value.trim());
  if (!match) return null;
  let h = Number(match[1]);
  const min = Number(match[2] ?? "0");
  const ampm = match[3]?.toLowerCase().replace(/\./g, "");
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === "pm" && h !== 12) h += 12;
    if (ampm === "am" && h === 12) h = 0;
  } else if (!match[2]) return null;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** The media column's entries: file names, library links or paths. */
export function splitImportMedia(value: string | null | undefined): string[] {
  return (value ?? "").split(/[;|\n]/).map((v) => v.trim()).filter(Boolean);
}

/** A media library link (…/storage/v1/object/public/media/<path>, or the R2 bucket's <base>/<path>) → its path; null for anything else. */
function libraryPath(entry: string): string | null {
  if (!/^https?:\/\//i.test(entry)) return null;
  const r2 = r2PublicBase();
  if (r2 && entry.startsWith(`${r2}/`)) {
    try {
      return decodeURIComponent(entry.slice(r2.length + 1).replace(/[?#].*$/, ""));
    } catch {
      return null;
    }
  }
  try {
    const marker = `/storage/v1/object/public/${MEDIA_BUCKET}/`;
    const u = new URL(entry);
    const at = u.pathname.indexOf(marker);
    return at < 0 ? null : decodeURIComponent(u.pathname.slice(at + marker.length));
  } catch {
    return null;
  }
}

/**
 * Finds the rows' pictures and videos in the account's media library (as the person, so its row-level security
 * applies): by link, or by file name when exactly one file has it.
 */
async function resolveImportMedia(tx: UserTx, subAccountId: string, entries: string[]) {
  const found = new Map<string, { path: string } | { problem: string }>();
  if (!entries.length) return found;
  const paths = [...new Set(entries.map(libraryPath).filter((p): p is string => !!p))];
  const names = [...new Set(entries.filter((e) => !libraryPath(e)))];
  const rows = await tx
    .select({ name: mediaAssets.name, path: mediaAssets.path })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.deletedAt), or(paths.length ? inArray(mediaAssets.path, paths) : undefined, names.length ? inArray(mediaAssets.name, names) : undefined)))
    .orderBy(desc(mediaAssets.createdAt));
  for (const e of entries) {
    const path = libraryPath(e);
    if (path) {
      found.set(e, rows.some((r) => r.path === path) ? { path } : { problem: `"${e}" isn't in this account's Library.` });
      continue;
    }
    const same = rows.filter((r) => r.name === e);
    found.set(
      e,
      same.length === 1
        ? { path: same[0]!.path }
        : { problem: same.length ? `Several files in the Library are named "${e}". Use the file's link instead.` : `No file named "${e}" in the Library.` },
    );
  }
  return found;
}

/**
 * Bulk upload: one post per row, to the same accounts, saved as drafts, sent for approval or scheduled (GoHighLevel's
 * CSV upload in the social planner). Each row is saved on its own (a savepoint), as the person, with the same checks as
 * the composer; rows with problems are reported by row number (the header is row 1) and the rest are still added.
 */
export async function importSocialPosts(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { rows: SocialImportRow[]; accountIds: string[]; action: Exclude<SocialSaveAction, "now"> },
  timezone: string,
  now = new Date(),
): Promise<SocialImportResult> {
  const d = importInput.parse(input);
  if (d.action !== "draft" && !d.accountIds.length) throw new UserFacingError("Pick the accounts to post to.");
  const result: SocialImportResult = { created: 0, problems: [] };
  const library = await resolveImportMedia(tx, scope.subAccountId, [...new Set(d.rows.flatMap((r) => splitImportMedia(r.media)))]);
  for (const [i, r] of d.rows.entries()) {
    const row = i + 2;
    const text = r.text.trim();
    const hasDate = r.date.trim() !== "" || r.time.trim() !== "";
    const date = parseImportDate(r.date);
    const time = parseImportTime(r.time);
    if (!text) {
      result.problems.push({ row, message: "No text." });
      continue;
    }
    if (hasDate && (!date || !time)) {
      result.problems.push({ row, message: !date ? `"${r.date.trim()}" isn't a date (use 2026-12-25 or 25/12/2026).` : `"${r.time.trim()}" isn't a time (use 18:30 or 6:30 pm).` });
      continue;
    }
    if (!hasDate && d.action === "schedule") {
      result.problems.push({ row, message: "Add a date and time to schedule it." });
      continue;
    }
    const entries = splitImportMedia(r.media);
    if (entries.length > SOCIAL_MAX_MEDIA) {
      result.problems.push({ row, message: `Attach up to ${SOCIAL_MAX_MEDIA} files.` });
      continue;
    }
    const resolved = entries.map((e) => library.get(e)!);
    const missing = resolved.find((m): m is { problem: string } => "problem" in m);
    if (missing) {
      result.problems.push({ row, message: missing.problem });
      continue;
    }
    const media = resolved as { path: string }[];
    const scheduledAt = date && time ? zonedTimeToUtc(date, time, timezone).toISOString() : null;
    try {
      await tx.transaction((sp) =>
        createSocialPost(sp, scope, { body: text, firstComment: r.firstComment?.trim() || null, accountIds: d.accountIds, scheduledAt, format: "post", media, overrides: {} }, d.action, now),
      );
      result.created++;
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      result.problems.push({ row, message: error.message });
    }
  }
  return result;
}
