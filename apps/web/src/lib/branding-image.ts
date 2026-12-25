import { LOGO_MAX_BYTES, LOGO_TYPES, UserFacingError } from "@asr/core";
import { randomUUID } from "node:crypto";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const BRANDING_BUCKET = "branding";

function looksLike(type: keyof typeof LOGO_TYPES, bytes: Uint8Array): boolean {
  const hex = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  if (type === "image/png") return hex.startsWith("89504e470d0a1a0a");
  if (type === "image/jpeg") return hex.startsWith("ffd8ff");
  return hex.startsWith("52494646") && hex.slice(16, 24) === "57454250";
}

/**
 * Stores an account's logo, signature or stamp (PNG, JPG or WebP, checked by its bytes) in the public "branding" bucket
 * with the person's own session (storage RLS: settings.edit), and returns its public address.
 */
export async function uploadBrandingImage(ctx: { agencyId: string; subAccountId: string }, name: string, what: string, file: FormDataEntryValue | null): Promise<string> {
  if (!(file instanceof File) || file.size === 0) throw new UserFacingError("Choose an image file.");
  if (file.size > LOGO_MAX_BYTES) throw new UserFacingError(`The ${what} must be 1 MB or smaller.`);
  const type = file.type as keyof typeof LOGO_TYPES;
  if (!(type in LOGO_TYPES)) throw new UserFacingError("Use a PNG, JPG or WebP image.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLike(type, bytes)) throw new UserFacingError("That file doesn't look like a valid image.");
  const supabase = await createSupabaseServerClient();
  const path = `${ctx.agencyId}/${ctx.subAccountId}/${name}-${randomUUID()}.${LOGO_TYPES[type]}`;
  const { error } = await supabase.storage.from(BRANDING_BUCKET).upload(path, bytes, { contentType: type, cacheControl: "31536000", upsert: false });
  if (error) {
    console.error(`${what} upload failed`, error);
    throw new UserFacingError("Upload failed. Please try again.");
  }
  return supabase.storage.from(BRANDING_BUCKET).getPublicUrl(path).data.publicUrl;
}
