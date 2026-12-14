/**
 * "File upload" questions on forms (browser-safe; docs/FORMS.md "File upload"). The visitor picks one file; the
 * browser asks /api/forms/<form>/upload for a one-time address, sends the file straight to Storage, and keeps the
 * signed upload token as the question's value until the form is sent. On submit the server reads the file back and
 * checks its bytes (packages/core/src/form-files.ts); the response's answer then holds the file's name as its value
 * and the stored file as `file`.
 */

/** Each question's largest file: 10 MB unless the question sets its own (`maxMb`), at most 25 MB (the bucket's limit). */
export const FORM_FILE_DEFAULT_MB = 10;
export const FORM_FILE_LIMIT_MB = 25;
export const FORM_FILE_MAX_BYTES = FORM_FILE_LIMIT_MB * 1024 * 1024;
export const formFileMaxMb = (f: { maxMb?: number | null }) =>
  Math.min(FORM_FILE_LIMIT_MB, Math.max(1, Math.floor(f.maxMb ?? FORM_FILE_DEFAULT_MB)));
export const formFileMaxBytes = (f: { maxMb?: number | null }) => formFileMaxMb(f) * 1024 * 1024;

/** What the file picker offers; the server checks the bytes (photos are stored as WebP). */
export const FORM_FILE_ACCEPT =
  ".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/jpeg,image/png,image/webp,image/gif";

/** The kinds of file a question can take ("File types" in the builder); none chosen means all of them. */
export const FORM_FILE_TYPES = ["pdf", "word", "excel", "powerpoint", "image"] as const;
export type FormFileType = (typeof FORM_FILE_TYPES)[number];
export const FORM_FILE_TYPE_LABELS: Record<FormFileType, string> = {
  pdf: "PDF",
  word: "Word (DOCX)",
  excel: "Excel (XLSX)",
  powerpoint: "PowerPoint (PPTX)",
  image: "Photos (JPG, PNG, WebP, GIF)",
};
const TYPE_EXTS: Record<FormFileType, string[]> = {
  pdf: ["pdf"],
  word: ["docx"],
  excel: ["xlsx"],
  powerpoint: ["pptx"],
  image: ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"],
};
const TYPE_ACCEPT: Record<FormFileType, string> = {
  pdf: ".pdf,application/pdf",
  word: ".docx",
  excel: ".xlsx",
  powerpoint: ".pptx",
  image: ".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif",
};
/** A question's file types (all when it chose none). */
export const formFileTypes = (f: { fileTypes?: readonly FormFileType[] | null }): FormFileType[] =>
  f.fileTypes?.length ? FORM_FILE_TYPES.filter((t) => f.fileTypes!.includes(t)) : [...FORM_FILE_TYPES];
/** The file type a name's extension is, or null when no question takes it. */
export function formFileTypeOfName(name: string): FormFileType | null {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return FORM_FILE_TYPES.find((t) => TYPE_EXTS[t].includes(ext)) ?? null;
}
/** The file type of a stored file's content type (photos are stored as WebP). */
export function formFileTypeOfMime(type: string): FormFileType | null {
  if (type === "application/pdf") return "pdf";
  if (type.endsWith("wordprocessingml.document")) return "word";
  if (type.endsWith("spreadsheetml.sheet")) return "excel";
  if (type.endsWith("presentationml.presentation")) return "powerpoint";
  return type.startsWith("image/") ? "image" : null;
}
/** The file picker's accept list for a question. */
export const formFileAccept = (f: { fileTypes?: readonly FormFileType[] | null }) => formFileTypes(f).map((t) => TYPE_ACCEPT[t]).join(",");
/** "PDF or Photos (…)": what a question takes, for messages. */
export function formFileTypesText(f: { fileTypes?: readonly FormFileType[] | null }) {
  const names = formFileTypes(f).map((t) => FORM_FILE_TYPE_LABELS[t]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0]!;
}

/** How many files a question takes: 1 unless it allows more ("Allow up to N files"), at most 5. */
export const FORM_FILE_MAX_COUNT = 5;
export const formFileMaxCount = (f: { maxFiles?: number | null }) => Math.min(FORM_FILE_MAX_COUNT, Math.max(1, Math.floor(f.maxFiles ?? 1)));

export const FORM_FILE_TYPES_HELP = "Attach a PDF, Word, Excel or PowerPoint file, or a photo (JPG, PNG, WebP or GIF).";

/** The value a file question has while the form is being filled in: a signed upload token. */
export const FORM_UPLOAD_PREFIX = "ffu1.";
export const isFormUploadToken = (v: unknown): v is string => typeof v === "string" && v.startsWith(FORM_UPLOAD_PREFIX) && v.length < 2000;
/** The file name an upload token was made for (for showing it again; the server checks the token's signature). */
export function formUploadTokenName(token: string): string {
  try {
    const body = token.slice(FORM_UPLOAD_PREFIX.length).split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
    const claim = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))) as { n?: unknown };
    return typeof claim.n === "string" ? claim.n : "File";
  } catch {
    return "File";
  }
}

/**
 * A stored file on a response's answer: { label, value: name, file } for a one-file question, or { label, value:
 * "a.pdf, b.jpg", files: [...] } for one that takes several.
 */
export type FormFileAnswer = { path: string; name: string; size: number; type: string };

export function isFormFileAnswer(v: unknown): v is FormFileAnswer {
  if (!v || typeof v !== "object") return false;
  const f = v as Record<string, unknown>;
  return typeof f.path === "string" && typeof f.name === "string" && typeof f.size === "number" && typeof f.type === "string";
}

/** "2.4 MB" / "830 KB". */
export function formFileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The stored files of an answer (`file` or `files`), checked; [] when it has none. */
export function formAnswerFiles(a: { file?: unknown; files?: unknown } | null | undefined): FormFileAnswer[] {
  if (!a) return [];
  if (Array.isArray(a.files)) return a.files.filter(isFormFileAnswer);
  return isFormFileAnswer(a.file) ? [a.file] : [];
}
