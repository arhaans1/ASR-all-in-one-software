"use server";

import {
  createCommWebhook,
  deleteCommWebhook,
  getCommWebhook,
  rotateCommWebhookSecret,
  sendCommWebhookTest,
  updateCommWebhook,
  UserFacingError,
  type CommWebhookInput,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/**
 * Team Chat webhooks (docs/COMM-HUB.md "Webhooks"). Everything is read and changed as the signed-in person (RLS: your
 * own, or the agency's for its owners). Only the test ping uses the service role, after the person's own read.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => {
  if (typeof v !== "string" || !UUID.test(v)) throw new UserFacingError("Webhook not found.");
  return v;
};
const refresh = (agencyId: string) => revalidatePath(`/agency/${agencyId}/chat/webhooks`);

export async function createWebhookAction(agencyId: string, scope: "personal" | "agency", input: CommWebhookInput): Promise<DataResult<{ signingSecret: string }>> {
  return runDataAction(async () => {
    const ctx = await assertAgencySection(agencyId, "chat");
    const r = await asUser((tx) => createCommWebhook(tx, { agencyId, userId: ctx.userId }, scope === "agency" ? "agency" : "personal", input));
    refresh(agencyId);
    return { signingSecret: r.signingSecret };
  }, "createCommWebhook");
}

export async function updateWebhookAction(agencyId: string, webhookId: string, patch: Partial<CommWebhookInput>): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "chat");
    await asUser((tx) => updateCommWebhook(tx, agencyId, id(webhookId), patch));
    refresh(agencyId);
    return null;
  }, "updateCommWebhook");
}

export async function rotateWebhookSecretAction(agencyId: string, webhookId: string): Promise<DataResult<{ signingSecret: string }>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "chat");
    const r = await asUser((tx) => rotateCommWebhookSecret(tx, agencyId, id(webhookId)));
    refresh(agencyId);
    return { signingSecret: r.signingSecret };
  }, "rotateCommWebhookSecret");
}

export async function testWebhookAction(agencyId: string, webhookId: string): Promise<DataResult<{ ok: boolean; status: number | null; error: string | null }>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "chat");
    const webhook = await asUser((tx) => getCommWebhook(tx, agencyId, id(webhookId)));
    const r = await sendCommWebhookTest((fn) => withService(getDatabase(), fn), agencyId, webhook);
    refresh(agencyId);
    return { ok: r.ok, status: r.status, error: r.error };
  }, "sendCommWebhookTest");
}

export async function deleteWebhookAction(agencyId: string, webhookId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "chat");
    await asUser((tx) => deleteCommWebhook(tx, agencyId, id(webhookId)));
    refresh(agencyId);
    return null;
  }, "deleteCommWebhook");
}
