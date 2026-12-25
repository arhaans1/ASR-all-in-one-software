"use server";

import { parseColorList, saveBrandKit, saveTaxProfile, setSubAccountLogo } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { BRANDING_BUCKET, uploadBrandingImage } from "@/lib/branding-image";
import { asUser, requireSubAccount } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function storagePath(url: string | null): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${BRANDING_BUCKET}/`;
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

/**
 * Removes a replaced dark-mode logo's file. The main logo's stays: proposals, contracts and invoices already sent carry
 * its address (docs/DOCUMENTS.md "Logo").
 */
async function removeOldLogo(previous: string | null, variant: "light" | "dark") {
  const old = variant === "dark" ? storagePath(previous) : null;
  if (!old) return;
  const supabase = await createSupabaseServerClient();
  await supabase.storage.from(BRANDING_BUCKET).remove([old]);
}

async function uploadBusinessLogo(subAccountId: string, variant: "light" | "dark", form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const url = await uploadBrandingImage({ agencyId: ctx.agency.id, subAccountId }, variant === "dark" ? "logo-dark" : "logo", "logo", form.get("logo"));
    const previous = await asUser((tx) => setSubAccountLogo(tx, { agencyId: ctx.agency.id, subAccountId }, url, variant));
    await removeOldLogo(previous, variant);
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
    await removeOldLogo(previous, variant);
    revalidatePath(`/s/${subAccountId}/profile`);
    return { message: variant === "dark" ? "Dark-mode logo removed." : "Logo removed." };
  });
}
