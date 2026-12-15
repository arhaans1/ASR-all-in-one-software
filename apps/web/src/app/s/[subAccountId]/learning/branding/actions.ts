"use server";

import { PORTAL_IMAGES, savePortalSettings, type PortalSettingsInput } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

const TEXT = ["portalName", "tagline", "brandColor", "accentColor", "defaultTheme", "font", "memberAlias", "teamAlias", "welcomeMessage"] as const;

/** Branding tab (docs/COURSES.md "Portal branding"): every field at once; an empty field falls back to the brand kit. */
export async function savePortalBrandingAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireLearning(sub);
    const input: Record<string, string> = {};
    for (const key of [...TEXT, ...PORTAL_IMAGES.map((i) => i.key)]) {
      const v = form.get(key);
      input[key] = typeof v === "string" ? v : "";
    }
    // A colour box always has a value: only use it when "Use my own colour" is ticked.
    if (form.get("useBrandColor") !== "on") input.brandColor = "";
    if (form.get("useAccentColor") !== "on") input.accentColor = "";
    // The community being worked on (docs/MULTI-PORTAL.md "In the CRM").
    await asUser((tx) => savePortalSettings(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: ctx.portal.id }, input as PortalSettingsInput));
    revalidatePath(`/s/${sub}/learning/branding`);
    // Every portal's pages are served from the account's route (the proxy rewrites other portals' addresses there).
    revalidatePath(`/learn/${sub}`, "layout");
    return { message: "Saved. The portal shows your branding now." };
  });
}
