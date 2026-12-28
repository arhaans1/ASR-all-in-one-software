"use server";

import { connectOtpEmbedded, connectOtpManually, getAgencyOtpSettings, pickOtpChannel, refreshAgencyOtp, removeAgencyOtpSender, sendAgencyOtpTest, submitAgencyOtpTemplate, UserFacingError, type OtpConnected } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";
import { otpDb } from "@/lib/whatsapp-otp";

/**
 * Agency settings → WhatsApp OTP (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"). Owners, admins and
 * platform staff on a visit; the database checks the same. No step returns a token.
 */
const allow = (agencyId: string) => assertAgencySection(agencyId, "whatsapp_otp");
const refresh = (agencyId: string) => revalidatePath(`/agency/${agencyId}/settings`);

/** What to say, and do next, right after connecting. */
function connectedMessage(r: OtpConnected): string {
  const who = r.address ? `${r.address} is connected.` : "The number is connected.";
  if (!r.registered) return `Saved. WhatsApp is still registering the number: ${r.pendingReason ?? "we'll finish it automatically."}`;
  if (r.templateStatus === "APPROVED") return `${who} Its code template is already approved, so sign-in codes go from it now.`;
  if (r.templateStatus === "PENDING") return `${who} Its code template is in Meta's review.`;
  return `${who} Next: submit the code template.`;
}

export async function connectOtpManuallyAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await allow(agencyId);
    const r = await connectOtpManually(otpDb, agencyId, { wabaId: formText(form, "wabaId"), phoneNumberId: formText(form, "phoneNumberId"), accessToken: formText(form, "accessToken") });
    refresh(agencyId);
    return { message: connectedMessage(r) };
  }, "connectAgencyOtp");
}

export async function pickOtpChannelAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await allow(agencyId);
    const channelId = formText(form, "channelId");
    if (!channelId) throw new UserFacingError("Pick a number.");
    const r = await pickOtpChannel(otpDb, agencyId, channelId);
    refresh(agencyId);
    return { message: connectedMessage(r) };
  }, "pickAgencyOtpChannel");
}

export async function connectOtpEmbeddedAction(agencyId: string, input: Parameters<typeof connectOtpEmbedded>[2]): Promise<DataResult<{ address: string; registered: boolean; pendingReason: string | null }>> {
  return runDataAction(async () => {
    await allow(agencyId);
    const r = await connectOtpEmbedded(otpDb, agencyId, input);
    refresh(agencyId);
    return { address: r.address ?? "your number", registered: r.registered, pendingReason: r.pendingReason };
  }, "connectAgencyOtpEmbedded");
}

/** What's saved for this WhatsApp Business Account: the connect card asks while Meta's steps are still running. */
export async function otpConnectionStateAction(agencyId: string, wabaId: string): Promise<DataResult<{ connected: boolean; address: string | null; registration: string | null }>> {
  return runDataAction(async () => {
    await allow(agencyId);
    const { sender } = await asUser((tx) => getAgencyOtpSettings(tx, agencyId));
    if (!sender || sender.source !== "own" || sender.wabaId !== wabaId) return { connected: false, address: null, registration: null };
    return { connected: true, address: sender.address, registration: sender.status === "connected" ? "done" : "pending" };
  }, "agencyOtpState");
}

export async function submitOtpTemplateAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await allow(agencyId);
    const r = await submitAgencyOtpTemplate(otpDb, agencyId);
    refresh(agencyId);
    if (r.status === "APPROVED") return { message: "The code template is approved. Sign-in codes go from your number now." };
    return { message: r.submitted ? "Template submitted. Meta usually answers within a few minutes." : "The template is already in Meta's review." };
  }, "submitAgencyOtpTemplate");
}

export async function refreshOtpAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await allow(agencyId);
    const r = await refreshAgencyOtp(otpDb, agencyId);
    refresh(agencyId);
    if (!r.registered) return { message: `Still registering: ${r.reason ?? "try again later."}` };
    return { message: r.templateStatus ? `Checked with Meta. The code template is ${r.templateStatus.toLowerCase()}.` : "Checked with Meta. The code template isn't submitted yet." };
  }, "refreshAgencyOtp");
}

export async function disconnectOtpAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await allow(agencyId);
    await removeAgencyOtpSender(otpDb, agencyId);
    refresh(agencyId);
    return { message: "Disconnected. Sign-in codes go from the platform's number again." };
  }, "disconnectAgencyOtp");
}

export async function sendOtpTestAction(agencyId: string, input: { phone: string; country?: string }): Promise<DataResult<{ to: string }>> {
  return runDataAction(async () => {
    await allow(agencyId);
    return sendAgencyOtpTest(otpDb, agencyId, String(input?.phone ?? ""), input?.country);
  }, "sendAgencyOtpTest");
}
