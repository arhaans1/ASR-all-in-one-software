/**
 * "File upload" questions on forms (browser-safe; docs/FORMS.md "File upload"). The visitor picks one file; the
 * browser asks /api/forms/<form>/upload for a one-time address, sends the file straight to Storage, and keeps the
 * signed upload token as the question's value until the form is sent. On submit the server reads the file back and
 * checks its bytes (packages/core/src/form-files.ts); the response's answer then holds the file's name as its value
 * and the stored file as `file`.
 */

export const FORM_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** What the file picker offers; the server checks the bytes (photos are stored as WebP). */
export const FORM_FILE_ACCEPT =
  ".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/jpeg,image/png,image/webp,image/gif";

export const FORM_FILE_TYPES_HELP = "Attach a PDF, Word, Excel or PowerPoint file, or a photo (JPG, PNG or WebP), up to 10 MB.";

/** The value a file question has while the form is being filled in: a signed upload token. */
export const FORM_UPLOAD_PREFIX = "ffu1.";
export const isFormUploadToken = (v: unknown): v is string => typeof v === "string" && v.startsWith(FORM_UPLOAD_PREFIX) && v.length < 2000;

/** A stored file on a response's answer: { label, value: name, file }. */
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
