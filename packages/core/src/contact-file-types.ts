/**
 * Files on a contact (docs/CONTACTS.md "Files"): what can be added and how big, shared by the browser (the Files card)
 * and the server. The bucket "contact-files" allows exactly these types (migration 1253).
 */

export const CONTACT_FILES_BUCKET = "contact-files";
export const CONTACT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Files added in one go from the card. */
export const CONTACT_FILES_PER_UPLOAD = 10;

/** No HTML, SVG or scripts: the same list as Conversations' attachments. */
export const CONTACT_FILE_TYPES = [
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/heic",
  "application/pdf", "text/plain", "text/csv",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/zip", "audio/mpeg", "audio/ogg", "video/mp4",
] as const;
export type ContactFileType = (typeof CONTACT_FILE_TYPES)[number];

/** The file picker's accept list (types plus extensions, for browsers that don't know a type). */
export const CONTACT_FILE_ACCEPT = [
  ...CONTACT_FILE_TYPES,
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".pdf", ".txt", ".csv", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip", ".mp3", ".ogg", ".mp4",
].join(",");

const BY_EXTENSION: Record<string, ContactFileType> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip", mp3: "audio/mpeg", ogg: "audio/ogg", mp4: "video/mp4",
};

/** The type a file is stored as: what the browser says when it's one we take, else from its extension, else null. */
export function contactFileType(file: { name: string; type: string }): ContactFileType | null {
  const declared = file.type.toLowerCase();
  if ((CONTACT_FILE_TYPES as readonly string[]).includes(declared)) return declared as ContactFileType;
  if (declared === "image/jpg") return "image/jpeg";
  if (declared === "application/x-zip-compressed") return "application/zip";
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return (ext && BY_EXTENSION[ext]) || null;
}

/** Why a picked file can't be added, or null. */
export function contactFileProblem(file: { name: string; size: number; type: string }): string | null {
  if (!file.size) return `“${file.name}” is empty.`;
  if (file.size > CONTACT_FILE_MAX_BYTES) return `“${file.name}” is bigger than 25 MB.`;
  if (!contactFileType(file)) return `“${file.name}” can't be added. Use images, PDF, Office files, text, CSV, zip, audio or MP4.`;
  return null;
}

/** A broad kind for the card's icon. */
export function contactFileKind(type: string): "image" | "pdf" | "doc" | "sheet" | "slides" | "audio" | "video" | "zip" | "text" {
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type === "application/zip") return "zip";
  if (/word/.test(type)) return "doc";
  if (/excel|spreadsheet|csv/.test(type)) return "sheet";
  if (/powerpoint|presentation/.test(type)) return "slides";
  return "text";
}

/** Images and PDFs open in the browser; everything else downloads. */
export const contactFileOpensInline = (type: string) => type.startsWith("image/") && type !== "image/heic" || type === "application/pdf";

export const formatFileSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
