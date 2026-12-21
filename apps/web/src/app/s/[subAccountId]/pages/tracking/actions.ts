"use server";

import {
  canManage,
  checkMetaDatasetToken,
  deleteMetaDataset,
  saveFunnelTracking,
  saveMetaDataset,
  savePageTrackingCode,
  saveSiteTracking,
  sendMetaTestEvent,
  setDefaultMetaDataset,
  setMetaDatasetEnabled,
  setSiteGa4MeasurementId,
  UserFacingError,
} from "@asr/core";
import { AUTO_META_EVENT_KEYS, RENAMABLE_AUTO_EVENT_NAMES } from "@asr/core/meta-event-schema";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const ADMIN_ONLY = "Only admins can change tracking.";

/**
 * The automatic-event switches from the Tracking form (unchecked boxes aren't sent: each is saved as on or off),
 * and the names they're sent with (blank: the default; invalid names are dropped when saved).
 */
function autoEventsFrom(form: FormData): Record<string, unknown> | undefined {
  if (form.get("autoEventsShown") !== "1") return undefined;
  const out: Record<string, unknown> = {};
  for (const k of [...AUTO_META_EVENT_KEYS, "viewContent"]) out[k] = form.get(`auto.${k}`) === "on";
  const names: Record<string, string> = {};
  for (const d of RENAMABLE_AUTO_EVENT_NAMES) names[d] = formText(form, `autoName.${d}`);
  out.names = names;
  return out;
}

async function admin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) throw new UserFacingError(ADMIN_ONLY);
  return ctx;
}

function refresh(subAccountId: string) {
  revalidatePath(`/s/${subAccountId}/pages/tracking`);
  revalidatePath(`/s/${subAccountId}/funnels`, "layout");
}

/** Add (no id) or edit a dataset. The token is only ever written, never shown again. */
export async function saveMetaDatasetAction(subAccountId: string, datasetId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    await asUser((tx) =>
      saveMetaDataset(
        tx,
        { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId },
        { name: formText(form, "name"), pixelId: formText(form, "pixelId"), token: formText(form, "token"), testEventCode: formText(form, "testEventCode") },
        datasetId ?? undefined,
      ),
    );
    refresh(subAccountId);
    return { message: datasetId ? "Dataset saved." : "Dataset added. Send a test event to check it." };
  });
}

export async function setMetaDatasetEnabledAction(subAccountId: string, datasetId: string, enabled: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    await asUser((tx) => setMetaDatasetEnabled(tx, subAccountId, datasetId, enabled));
    refresh(subAccountId);
  });
}

export async function deleteMetaDatasetAction(subAccountId: string, datasetId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    await asUser((tx) => deleteMetaDataset(tx, subAccountId, datasetId));
    refresh(subAccountId);
  });
}

/** Sends a PageView with the dataset's test event code (Events Manager → Test events). */
export async function sendMetaTestEventAction(subAccountId: string, datasetId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    const db = getDatabase();
    const result = await sendMetaTestEvent({ user: (fn) => asUser((tx) => fn(tx)), service: (fn) => withService(db, fn) }, subAccountId, datasetId);
    refresh(subAccountId);
    const trace = result.fbtraceId ? ` (fbtrace_id ${result.fbtraceId})` : "";
    if (!result.ok) throw new UserFacingError(`Meta didn't accept the test event: ${result.error}${trace}`);
    return {
      message: result.testEventCode
        ? `Meta received ${result.eventsReceived} event${result.eventsReceived === 1 ? "" : "s"}${trace}. Look in Events Manager → Test events (code ${result.testEventCode}).`
        : `Meta received ${result.eventsReceived} event${result.eventsReceived === 1 ? "" : "s"}${trace}. Add a test event code to see test events under Events Manager → Test events.`,
    };
  }, "sendMetaTestEvent");
}

/** Asks Meta for the dataset with its token (no event, nothing saved): whether the token still works. */
export async function checkMetaTokenAction(subAccountId: string, datasetId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    const db = getDatabase();
    const result = await checkMetaDatasetToken({ user: (fn) => asUser((tx) => fn(tx)), service: (fn) => withService(db, fn) }, subAccountId, datasetId);
    if (!result.ok) throw new UserFacingError(result.tokenRejected ? `Meta rejected the token: ${result.error} Generate a new one in Events Manager → Settings → Conversions API.` : `Couldn't check the token: ${result.error}`);
    return { message: `The token works${result.datasetName ? ` (Meta calls this dataset "${result.datasetName}")` : ""}.` };
  }, "checkMetaToken");
}

/** The default dataset for every published page (funnels with their own keep theirs). */
export async function setDefaultMetaDatasetAction(subAccountId: string, datasetId: string | null, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    await asUser((tx) => setDefaultMetaDataset(tx, { agencyId: ctx.agency.id, subAccountId }, datasetId));
    refresh(subAccountId);
    return { message: datasetId ? "Default dataset set: every published page without a funnel dataset loads it." : "No default dataset." };
  });
}

export async function saveSiteTrackingAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    await asUser((tx) =>
      saveSiteTracking(tx, { agencyId: ctx.agency.id, subAccountId }, { metaDatasetId: formText(form, "metaDatasetId"), headCode: formText(form, "headCode"), bodyCode: formText(form, "bodyCode"), autoEvents: autoEventsFrom(form) }),
    );
    refresh(subAccountId);
    return { message: "Site tracking saved." };
  });
}

export async function saveFunnelTrackingAction(subAccountId: string, funnelId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    await asUser((tx) => saveFunnelTracking(tx, subAccountId, funnelId, { metaDatasetId: formText(form, "metaDatasetId"), headCode: formText(form, "headCode"), bodyCode: formText(form, "bodyCode"), autoEvents: autoEventsFrom(form) }));
    refresh(subAccountId);
    return { message: "Funnel tracking saved." };
  });
}

export async function savePageCodeAction(subAccountId: string, pageId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => savePageTrackingCode(tx, subAccountId, pageId, { headCode: formText(form, "headCode"), bodyCode: formText(form, "bodyCode") }));
    revalidatePath(`/s/${subAccountId}/pages/${pageId}`);
    return { message: "Page code saved. Publish the page to put it live." };
  });
}

/**
 * The site's GA4 Measurement ID (docs/GOOGLE_ANALYTICS.md "Tag on funnel pages"): blank uses the linked GA4 property's.
 * Google's fixed gtag.js tag, so no custom-code permission is needed; admins only (RLS).
 */
export async function saveGa4MeasurementIdAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    const id = await asUser((tx) => setSiteGa4MeasurementId(tx, { agencyId: ctx.agency.id, subAccountId }, formText(form, "ga4MeasurementId")));
    refresh(subAccountId);
    return { message: id ? `Saved. ${id} loads on your own domain's pages.` : "Saved. Pages use your linked GA4 property's Measurement ID." };
  });
}
