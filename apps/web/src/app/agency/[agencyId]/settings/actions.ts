"use server";

import {
  addDomainToVercel,
  agencyAppDomain,
  checkDomainOnVercel,
  createMenuLink,
  deleteMenuLink,
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  moveMenuLink,
  removeAgencyAppDomain,
  removeDomainFromVercel,
  saveAiLeadCheckAccounts,
  saveLeadCheckAccounts,
  saveMailboxChecker,
  savePhoneChecker,
  setAgencyAppDomain,
  setAgencyAppDomainStatus,
  setAgencyLogo,
  setNotetakerAccounts,
  testPhoneChecker,
  updateAgencySettings,
  updateMenuLink,
  updateOnboardingSettings,
  UserFacingError,
  type PhoneTestResult,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { purgeAppDomainBrands } from "@/lib/app-domain";
import { randomUUID } from "node:crypto";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const BUCKET = "branding";

async function requireOwner(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "settings");
  if (ctx.role === "staff") throw new UserFacingError("Only agency owners can change these settings.");
  return ctx;
}

function refresh(agencyId: string) {
  purgeAppDomainBrands();
  // Branding shows on every page of the agency and its client accounts.
  revalidatePath("/", "layout");
  revalidatePath(`/agency/${agencyId}/settings`);
}

/** Checks the file really is the image type it claims to be (not just its label). */
function looksLike(type: keyof typeof LOGO_TYPES, bytes: Uint8Array): boolean {
  const hex = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  if (type === "image/png") return hex.startsWith("89504e470d0a1a0a");
  if (type === "image/jpeg") return hex.startsWith("ffd8ff");
  return hex.startsWith("52494646") && hex.slice(16, 24) === "57454250"; // RIFF....WEBP
}

/** Storage path of a logo URL in our bucket, or null if it isn't one of ours. */
function storagePath(url: string | null): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length));
}

export async function updateAgencySettingsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    await asUser((tx) =>
      updateAgencySettings(tx, agencyId, { name: formText(form, "name"), primaryColor: formText(form, "primaryColor") }),
    );
    refresh(agencyId);
    return { message: "Saved." };
  });
}

export async function uploadLogoAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return uploadLogo(agencyId, "light", form);
}

/** The optional logo for dark backgrounds (light text), shown by mail apps in dark mode. */
export async function uploadDarkLogoAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return uploadLogo(agencyId, "dark", form);
}

async function uploadLogo(agencyId: string, variant: "light" | "dark", form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    const file = form.get("logo");
    if (!(file instanceof File) || file.size === 0) throw new UserFacingError("Choose an image file.");
    if (file.size > LOGO_MAX_BYTES) throw new UserFacingError("The logo must be 1 MB or smaller.");
    const type = file.type as keyof typeof LOGO_TYPES;
    if (!(type in LOGO_TYPES)) throw new UserFacingError("Use a PNG, JPG or WebP image.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!looksLike(type, bytes)) throw new UserFacingError("That file doesn't look like a valid image.");

    // Uploaded as the signed-in user: storage rules only let this agency's owners write here.
    const supabase = await createSupabaseServerClient();
    const path = `${agencyId}/${variant === "dark" ? "logo-dark" : "logo"}-${randomUUID()}.${LOGO_TYPES[type]}`;
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: type, cacheControl: "31536000", upsert: false });
    if (error) {
      console.error("logo upload failed", error);
      throw new UserFacingError("Upload failed. Please try again.");
    }
    const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);

    const previous = await asUser((tx) => setAgencyLogo(tx, agencyId, data.publicUrl, variant));
    const old = storagePath(previous);
    if (old) await supabase.storage.from(BUCKET).remove([old]); // best effort clean-up
    refresh(agencyId);
    return { message: variant === "dark" ? "Dark-mode logo updated." : "Logo updated." };
  });
}

export async function removeLogoAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return removeLogo(agencyId, "light");
}

export async function removeDarkLogoAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return removeLogo(agencyId, "dark");
}

async function removeLogo(agencyId: string, variant: "light" | "dark"): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    const previous = await asUser((tx) => setAgencyLogo(tx, agencyId, null, variant));
    const old = storagePath(previous);
    if (old) {
      const supabase = await createSupabaseServerClient();
      await supabase.storage.from(BUCKET).remove([old]);
    }
    refresh(agencyId);
    return { message: variant === "dark" ? "Dark-mode logo removed." : "Logo removed." };
  });
}

export async function updateOnboardingSettingsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    await asUser((tx) => updateOnboardingSettings(tx, agencyId, {
        metaBusinessId: formText(form, "metaBusinessId"),
        welcomeVideoUrl: formText(form, "welcomeVideoUrl"),
        metaVideoUrl: formText(form, "metaVideoUrl"),
        metaInstructions: formText(form, "metaInstructions"),
      }));
    refresh(agencyId);
    return { message: "Saved." };
  });
}

/** Lead validation: the agency's optional paid mailbox checker (ZeroBounce or NeverBounce) and its key. */
export async function saveMailboxCheckerAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    await asUser((tx) =>
      saveMailboxChecker(tx, agencyId, {
        provider: formText(form, "provider") as "zerobounce" | "neverbounce",
        apiKey: formText(form, "apiKey") || undefined,
        enabled: form.get("enabled") === "on",
      }),
    );
    revalidatePath(`/agency/${agencyId}/settings`);
    return { message: "Saved." };
  });
}

/** Lead validation: the agency's optional paid phone checker (Twilio Lookup), its account and what it blocks. */
export async function savePhoneCheckerAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    await asUser((tx) =>
      savePhoneChecker(tx, agencyId, {
        accountSid: formText(form, "accountSid") || undefined,
        authToken: formText(form, "authToken") || undefined,
        enabled: form.get("enabled") === "on",
        blockNonFixedVoip: form.get("blockNonFixedVoip") === "on",
        blockFixedVoip: form.get("blockFixedVoip") === "on",
        blockLandline: form.get("blockLandline") === "on",
      }),
    );
    revalidatePath(`/agency/${agencyId}/settings`);
    return { message: "Saved." };
  });
}

/** Lead validation: which subaccounts use the paid mailbox and phone checks. `changes`: only the switches that moved. */
export async function saveLeadCheckAccountsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    const scope = (name: string) => (formText(form, name) || undefined) as "selected" | "all" | undefined;
    const accounts = JSON.parse(formText(form, "changes") || "[]");
    await asUser((tx) => saveLeadCheckAccounts(tx, agencyId, { emailScope: scope("emailScope"), phoneScope: scope("phoneScope"), accounts }));
    revalidatePath(`/agency/${agencyId}/settings`);
    return { message: "Saved." };
  });
}

/** Which subaccounts can use the forms' AI answer check (docs/FORMS.md "Who may use it"). Agency owners and admins. */
export async function saveAiLeadCheckAccountsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "ai_lead_check");
    const scope = (formText(form, "scope") || undefined) as "selected" | "all" | undefined;
    await asUser((tx) => saveAiLeadCheckAccounts(tx, agencyId, { scope, accounts: JSON.parse(formText(form, "changes") || "[]") }));
    revalidatePath(`/agency/${agencyId}/settings`);
    return { message: "Saved." };
  });
}

/** Which accounts can use the meeting notetaker (docs/NOTETAKER.md). Agency owners and team managers. */
export async function saveNotetakerAccountsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, ["settings", "whatsapp_otp"]);
    await asUser((tx) => setNotetakerAccounts(tx, agencyId, JSON.parse(formText(form, "changes") || "[]")));
    revalidatePath(`/agency/${agencyId}/settings`);
    return { message: "Saved." };
  });
}

/** "Test a number": one live lookup with the saved account (owners and admins: the person's own read of it, RLS). */
export async function testPhoneCheckerAction(agencyId: string, number: string): Promise<DataResult<PhoneTestResult>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "settings");
    return testPhoneChecker(
      (fn) => asUser((tx) => fn(tx)),
      (fn) => withService(getDatabase(), fn),
      agencyId,
      String(number ?? "").slice(0, 40),
    );
  });
}

// ── White-label app domain ───────────────────────────────────────────────────────────

export async function setAppDomainAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireOwner(agencyId);
    const previous = agencyAppDomain(ctx.agency.branding)?.hostname ?? null;
    const hostname = await asUser((tx) => setAgencyAppDomain(tx, agencyId, formText(form, "hostname")));
    // Register it with the host for automatic HTTPS (outside the database transaction).
    if (previous && previous !== hostname) await removeDomainFromVercel(previous);
    const check = await addDomainToVercel(hostname);
    if (check) await asUser((tx) => setAgencyAppDomainStatus(tx, agencyId, hostname, check));
    refresh(agencyId);
    return { message: `${hostname} saved. Now add the DNS record shown.` };
  });
}

export async function checkAppDomainAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireOwner(agencyId);
    const domain = agencyAppDomain(ctx.agency.branding);
    if (!domain) return;
    const check = await checkDomainOnVercel(domain.hostname);
    if (!check) return { message: "Automatic checks aren't set up yet. The domain works once ASR adds it on the hosting side and its DNS record is in place." };
    await asUser((tx) => setAgencyAppDomainStatus(tx, agencyId, domain.hostname, check));
    refresh(agencyId);
    return { message: check.status === "active" ? `Connected. The app now runs at https://${domain.hostname}.` : (check.detail ?? "Still waiting for DNS.") };
  });
}

export async function removeAppDomainAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    const removed = await asUser((tx) => removeAgencyAppDomain(tx, agencyId));
    if (removed) await removeDomainFromVercel(removed);
    refresh(agencyId);
    return { message: "App domain removed." };
  });
}

/** Custom menu links in client accounts' sidebars (docs/HIERARCHY.md "Custom menu links"). */
function menuLinkForm(form: FormData) {
  const ids = form.getAll("subAccountIds").filter((v): v is string => typeof v === "string" && v !== "");
  return {
    label: formText(form, "label"),
    url: formText(form, "url"),
    openIn: formText(form, "openIn") === "embed" ? ("embed" as const) : ("new_tab" as const),
    subAccountIds: formText(form, "scope") === "some" ? ids : null,
  };
}

export async function saveMenuLinkAction(agencyId: string, linkId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    const input = menuLinkForm(form);
    await asUser((tx) => (linkId ? updateMenuLink(tx, agencyId, linkId, input) : createMenuLink(tx, agencyId, input).then(() => undefined)));
    refresh(agencyId);
    return { message: linkId ? "Link saved." : "Link added to the menu." };
  });
}

export async function deleteMenuLinkAction(agencyId: string, linkId: string): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    await asUser((tx) => deleteMenuLink(tx, agencyId, linkId));
    refresh(agencyId);
  });
}

export async function moveMenuLinkAction(agencyId: string, linkId: string, direction: "up" | "down"): Promise<ActionState> {
  return runAction(async () => {
    await requireOwner(agencyId);
    await asUser((tx) => moveMenuLink(tx, agencyId, linkId, direction === "up" ? "up" : "down"));
    refresh(agencyId);
  });
}
