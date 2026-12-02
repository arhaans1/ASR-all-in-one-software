/**
 * Files sent in Conversations. They live in the private Storage bucket "attachments" under
 * "<sub_account_id>/<random>/<file name>"; the database only keeps their path, name, size and type.
 */
import type { MessageAttachment } from "@asr/db";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { UserFacingError } from "./errors";

export type { MessageAttachment };
/** A file's bytes, read at send time (email). */
export type MailAttachment = { filename: string; contentType: string; content: Buffer };
/** A short-lived link to a file (WhatsApp fetches it). */
export type MediaLink = { url: string; filename: string; contentType: string };

export const ATTACHMENT_BUCKET = "attachments";
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENTS_MAX_TOTAL = 20 * 1024 * 1024;
export const ATTACHMENTS_MAX_COUNT = 5;

/** Same list as the bucket's allowed types (no HTML, SVG or scripts). */
export const ATTACHMENT_TYPES = [
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/heic",
  "application/pdf", "text/plain", "text/csv",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/zip", "audio/mpeg", "audio/ogg", "video/mp4",
] as const;

/** A tidy file name for storage paths and email headers. */
export function safeFileName(name: string) {
  const base = name.normalize("NFKD").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "-").replace(/^[.-]+/, "").slice(-120);
  return base || "file";
}

export function newAttachmentPath(subAccountId: string, name: string) {
  return `${subAccountId}/${randomUUID()}/${safeFileName(name)}`;
}

/** Checks an upload before it goes to Storage. */
export function checkUpload(file: { name: string; size: number; type: string }) {
  if (!file.size) throw new UserFacingError(`“${file.name}” is empty.`);
  if (file.size > ATTACHMENT_MAX_BYTES) throw new UserFacingError(`“${file.name}” is bigger than 10 MB.`);
  if (!(ATTACHMENT_TYPES as readonly string[]).includes(file.type)) throw new UserFacingError(`“${file.name}” can't be attached (use images, PDF, Office files, text, zip, audio or MP4).`);
}

export const attachmentListInput = (subAccountId: string) =>
  z
    .array(
      z.object({
        path: z.string().max(400).refine((p) => p.startsWith(`${subAccountId}/`) && !p.includes(".."), "That file doesn't belong to this account."),
        name: z.string().trim().min(1).max(200),
        size: z.number().int().min(1).max(ATTACHMENT_MAX_BYTES),
        type: z.enum(ATTACHMENT_TYPES),
      }),
    )
    .max(ATTACHMENTS_MAX_COUNT, `Attach up to ${ATTACHMENTS_MAX_COUNT} files.`)
    .refine((a) => a.reduce((n, f) => n + f.size, 0) <= ATTACHMENTS_MAX_TOTAL, "Attachments can be 20 MB in total.")
    .default([]);

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// ── Server-side Storage (background jobs, no user session) ──────────────────────────────

/** Storage access for background jobs: needs SUPABASE_SECRET_KEY (server only). */
export function serverStorageConfigured() {
  return !!(process.env.SUPABASE_SECRET_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL);
}

/** Saves a file into the attachments bucket with the server key (e.g. incoming email attachments). */
export async function uploadAttachmentAsServer(path: string, content: Buffer, contentType: string, f: typeof fetch = fetch) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  if (!key || !base) throw new Error("SUPABASE_SECRET_KEY is not set");
  const res = await f(`${base}/storage/v1/object/${ATTACHMENT_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: { apikey: key, "content-type": contentType, "x-upsert": "false" },
    body: new Uint8Array(content),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Storage upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
}
