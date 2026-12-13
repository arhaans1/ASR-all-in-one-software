"use server";

import { LOGO_MAX_BYTES, LOGO_TYPES, parseColorList, saveBrandKit, saveTaxProfile, setSubAccountLogo, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const BUCKET = "branding";

function looksLike(type: keyof typeof LOGO_TYPES, bytes: Uint8Array): boolean {
  const hex = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  if (type === "image/png") return hex.startsWith("89504e470d0a1a0a");
  if (type === "image/jpeg") return hex.startsWith("ffd8ff");
  return hex.startsWith("52494646") && hex.slice(16, 24) === "57454250";
}

function storagePath(url: string | null): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length));
}

export async function saveBrandKitAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx) =>
      saveBrandKit(tx, { agencyId: ctx.agency.id, subAccountId }, {
        colors: parseColorList(formText(form, "colors")),
        font: formText(form, "font") === "serif" ? "serif" : "sans",
        tagline: formText(form, "tagline"),
        voice: formText(form, "voice"),
        privacyUrl: formText(form, "privacyUrl"),
        termsUrl: formText(form, "termsUrl"),
        businessName: formText(form, "businessName"),
      }),
    );
    revalidatePath(`/s/${subAccountId}`, "layout");
    return { message: "Brand kit saved." };
  });
}

export async function saveTaxProfileAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx) =>
      saveTaxProfile(tx, { agencyId: ctx.agency.id, subAccountId }, {
        gstin: formText(form, "gstin"),
        legalName: formText(form, "legalName"),
        address: formText(form, "address"),
        hsnSac: formText(form, "hsnSac"),
        gstRate: formText(form, "gstRate") || 18,
        invoicePrefix: formText(form, "invoicePrefix"),
        emailBuyers: form.get("emailBuyers") === "on",
      }),
    );
    revalidatePath(`/s/${subAccountId}/profile`);
    revalidatePath(`/s/${subAccountId}/payments`);
    return { message: "Business profile saved." };
  });
}

export async function uploadBusinessLogoAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return uploadBusinessLogo(subAccountId, "light", form);
}

/** The optional logo for dark backgrounds (light text), shown by mail apps in dark mode. */
export async function uploadDarkBusinessLogoAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return uploadBusinessLogo(subAccountId, "dark", form);
}

async function uploadBusinessLogo(subAccountId: string, variant: "light" | "dark", form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const file = form.get("logo");
    if (!(file instanceof File) || file.size === 0) throw new UserFacingError("Choose an image file.");
    if (file.size > LOGO_MAX_BYTES) throw new UserFacingError("The logo must be 1 MB or smaller.");
    const type = file.type as keyof typeof LOGO_TYPES;
    if (!(type in LOGO_TYPES)) throw new UserFacingError("Use a PNG, JPG or WebP image.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!looksLike(type, bytes)) throw new UserFacingError("That file doesn't look like a valid image.");

    const supabase = await createSupabaseServerClient();
    const path = `${ctx.agency.id}/${subAccountId}/${variant === "dark" ? "logo-dark" : "logo"}-${randomUUID()}.${LOGO_TYPES[type]}`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, { contentType: type, cacheControl: "31536000", upsert: false });
    if (error) {
      console.error("business logo upload failed", error);
      throw new UserFacingError("Upload failed. Please try again.");
    }
    const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
    const previous = await asUser((tx) => setSubAccountLogo(tx, { agencyId: ctx.agency.id, subAccountId }, data.publicUrl, variant));
    const old = storagePath(previous);
    if (old) await supabase.storage.from(BUCKET).remove([old]);
    revalidatePath(`/s/${subAccountId}/profile`);
    return { message: variant === "dark" ? "Dark-mode logo updated." : "Logo updated." };
  });
}

export async function removeBusinessLogoAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return removeBusinessLogo(subAccountId, "light");
}

export async function removeDarkBusinessLogoAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return removeBusinessLogo(subAccountId, "dark");
}

async function removeBusinessLogo(subAccountId: string, variant: "light" | "dark"): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const previous = await asUser((tx) => setSubAccountLogo(tx, { agencyId: ctx.agency.id, subAccountId }, null, variant));
    const old = storagePath(previous);
    if (old) {
      const supabase = await createSupabaseServerClient();
      await supabase.storage.from(BUCKET).remove([old]);
    }
    revalidatePath(`/s/${subAccountId}/profile`);
    return { message: variant === "dark" ? "Dark-mode logo removed." : "Logo removed." };
  });
}
