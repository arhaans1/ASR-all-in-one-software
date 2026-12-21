"use server";

import { disconnectClarity, getClaritySettings, saveClaritySettings, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { clarityRefreshMessage, refreshClarityNow } from "@/lib/clarity";
import { asUser, requireModule } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/reporting/clarity`;

/**
 * Saves the account's Clarity project and (when typed) API token, as the person (RLS: the account's admins). With a new
 * token it's tested at once: one call to Clarity's export API, within the daily cap (docs/CLARITY.md).
 */
export async function saveClarityAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "reporting");
    const token = String(form.get("token") ?? "").trim();
    const saved = await asUser((tx) =>
      saveClaritySettings(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { projectId: String(form.get("projectId") ?? ""), token, enabled: form.get("enabled") === "on" }),
    );
    let message = saved.enabled ? "Saved. The Clarity script now loads on your published pages on your own domains." : "Saved. The Clarity script is turned off.";
    if (token && saved.enabled) {
      const r = clarityRefreshMessage(await refreshClarityNow(subAccountId));
      message = r.ok ? `Saved and connected. ${r.message.replace(/^Connected\. /, "")}` : `Saved, but the test didn't go through: ${r.message}`;
    }
    revalidatePath(path(subAccountId));
    return { message };
  }, "saveClarity");
}

/** "Refresh" / "Test & sync now": only after the person's own read of the settings (RLS), within the cap and cooldown. */
export async function refreshClarityAction(subAccountId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "reporting");
    const settings = await asUser((tx) => getClaritySettings(tx, subAccountId));
    if (!settings) throw new UserFacingError("Connect Microsoft Clarity first.");
    if (!settings.tokenHint) throw new UserFacingError("Add your Clarity API token first (Clarity → Settings → Data Export).");
    if (!settings.enabled) throw new UserFacingError("Turn Clarity on first.");
    const r = clarityRefreshMessage(await refreshClarityNow(subAccountId));
    revalidatePath(path(subAccountId));
    if (!r.ok) throw new UserFacingError(r.message);
    return r.message;
  }, "refreshClarity");
}

export async function disconnectClarityAction(subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "reporting");
    await asUser((tx) => disconnectClarity(tx, subAccountId));
    revalidatePath(path(subAccountId));
    return null;
  }, "disconnectClarity");
}
