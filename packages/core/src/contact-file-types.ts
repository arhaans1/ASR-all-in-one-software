import { blockedFileReason, bytesLabel, fileTypeOf, MAX_FILE_BYTES, opensInline } from "./file-types";

/**
 * Files on a contact (docs/CONTACTS.md "Files"): what can be added and how big, shared by the browser (the Files card)
 * and the server. The same rules as the Library (file-types.ts): any file but programs and installers.
 */

export const CONTACT_FILES_BUCKET = "contact-files";
/** 20 GB once Cloudflare R2 is set up; 25 MB in Supabase Storage (its bucket's own limit). */
export const CONTACT_FILE_LIMITS = { supabase: 25 * 1024 * 1024, r2: MAX_FILE_BYTES } as const;
export const CONTACT_FILE_MAX_BYTES = CONTACT_FILE_LIMITS.supabase;

/** The type a file is kept as, from its name, else what the browser says. */
export const contactFileType = (file: { name: string; type: string }): string => fileTypeOf(file.name, file.type).mime;

/** Why a picked file can't be added, or null. */
export function contactFileProblem(file: { name: string; size: number }, maxBytes: number = CONTACT_FILE_LIMITS.r2): string | null {
  const blocked = blockedFileReason(file.name);
  if (blocked) return `“${file.name}”: ${blocked}`;
  if (!file.size) return `“${file.name}” is empty.`;
  if (file.size > maxBytes) return `“${file.name}” is bigger than ${bytesLabel(maxBytes)}.`;
  return null;
}

/** A broad kind for the card's icon. */
export function contactFileKind(type: string): "image" | "pdf" | "doc" | "sheet" | "slides" | "audio" | "video" | "zip" | "text" {
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type === "application/zip" || type === "application/vnd.rar") return "zip";
  if (/word/.test(type)) return "doc";
  if (/excel|spreadsheet|csv/.test(type)) return "sheet";
  if (/powerpoint|presentation/.test(type)) return "slides";
  return "text";
}

/** What a browser can show opens there; everything else downloads. */
export const contactFileOpensInline = opensInline;

export const formatFileSize = bytesLabel;
