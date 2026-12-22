/**
 * Lesson attachments (downloads and pictures) and the helpers the course editor and the member portal share.
 * Browser-safe (docs/COURSES.md "Downloads").
 *
 * An attachment is either a web link ({ name, url }) or a file in the account's Library ({ name, file_id }). A Library
 * file is kept by its id, never by an address: the portal's download route checks the member's own read of the lesson
 * each time, then gives a fresh short-lived link, so the download never expires for members and never opens for anyone
 * else. Renaming or moving the file in the Library keeps it working; deleting it shows a warning in the course editor.
 */

import { storedFileType, withExtension } from "./file-types";

/** Lesson attachments that are pictures (shown in the lesson instead of as a download). */
export function isImageUrl(url: string): boolean {
  try {
    return /\.(png|jpe?g|gif|webp|avif)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** A download that's a web link. */
export type LessonLinkAttachment = { name: string; url: string };
/** A download that's a file in the account's Library. `name` is the label members see; "" shows the file's own name. */
export type LessonLibraryAttachment = { name: string; file_id: string };
export type LessonAttachment = LessonLinkAttachment | LessonLibraryAttachment;

export const isLibraryAttachment = (a: LessonAttachment): a is LessonLibraryAttachment => typeof (a as Partial<LessonLibraryAttachment>).file_id === "string";
/** A web link to a picture (shown in the lesson, not as a download). */
export const isImageLink = (a: LessonAttachment): a is LessonLinkAttachment => !isLibraryAttachment(a) && isImageUrl(a.url);

/** Pictures shown in the lesson; every other Library file is a download. */
const SHOWN_PICTURES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const isShownPicture = (mime: string) => SHOWN_PICTURES.has(mime);

/** What the most common downloads are called, and their extension; other types from file-types.ts. */
export const LESSON_FILE_TYPES: Record<string, { label: string; ext: string }> = {
  "application/pdf": { label: "PDF", ext: "pdf" },
  "application/msword": { label: "Word", ext: "doc" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { label: "Word", ext: "docx" },
  "application/vnd.ms-excel": { label: "Excel", ext: "xls" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { label: "Excel", ext: "xlsx" },
  "application/vnd.ms-powerpoint": { label: "PowerPoint", ext: "ppt" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { label: "PowerPoint", ext: "pptx" },
  "image/png": { label: "Image", ext: "png" },
  "image/jpeg": { label: "Image", ext: "jpg" },
  "image/webp": { label: "Image", ext: "webp" },
  "image/gif": { label: "Image", ext: "gif" },
};
export const lessonFileLabel = (mime: string, name = "") => LESSON_FILE_TYPES[mime]?.label ?? storedFileType({ mime, name }).label;

/** The file name a download is saved as: the Library name, with its type's extension when the name lacks it. */
export function downloadFileName(name: string, mime: string): string {
  // eslint-disable-next-line no-control-regex -- control characters never belong in a header's file name
  const clean = name.replace(/[\u0000-\u001f\u007f"\\/]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) || "download";
  const ext = LESSON_FILE_TYPES[mime]?.ext;
  if (!ext) return withExtension(clean, mime);
  const has = clean.toLowerCase().split(".").pop();
  const same = has === ext || (ext === "jpg" && has === "jpeg");
  return same ? clean : `${clean}.${ext}`;
}

/** What the portal knows about a lesson's live Library files (app.student_lesson_files), by id. */
export type StudentLessonFile = { name: string; mime: string };

/** One attachment as the member portal shows it. */
export type ShownAttachment = { key: string; name: string; href: string; image: boolean; library: boolean; type: string | null };

/**
 * The attachments a member sees: web links as they are, and Library files that are still in the Library (a deleted
 * one is left out) through the portal's download route (`fileHref`). Pictures come first in the lesson; the rest are
 * downloads.
 */
export function shownAttachments(attachments: readonly LessonAttachment[] | null | undefined, files: Record<string, StudentLessonFile> | null | undefined, fileHref: (fileId: string) => string): ShownAttachment[] {
  const out: ShownAttachment[] = [];
  for (const [i, a] of (attachments ?? []).entries()) {
    if (isLibraryAttachment(a)) {
      const f = files?.[a.file_id];
      if (!f) continue;
      const image = isShownPicture(f.mime);
      out.push({ key: `f${i}:${a.file_id}`, name: a.name.trim() || f.name, href: fileHref(a.file_id), image, library: true, type: image ? null : lessonFileLabel(f.mime, f.name) });
    } else if (typeof a.url === "string" && a.url) {
      out.push({ key: `u${i}:${a.url}`, name: a.name, href: a.url, image: isImageUrl(a.url), library: false, type: null });
    }
  }
  return out;
}
