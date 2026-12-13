/**
 * WhatsApp a team member's own phone (an alert for them, not a conversation with a contact): sent from the account's
 * default WhatsApp (QR) line, straight through the worker. No message row is stored, so nothing shows up in
 * Conversations and no contact, thread, Do not disturb or automation is touched. Used by the "Notify team" step.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { qrRecipient, workerClient, workerConfig } from "./whatsapp-qr";

export type TeamWhatsAppResult =
  | { status: "sent"; channelId: string; providerId: string }
  /** Nothing was tried: no number on their profile, an empty text, no WhatsApp (QR) line, or the default line isn't linked. */
  | { status: "skipped"; reason: "no_number" | "empty" | "not_configured" | "no_line" | "line_down"; detail: string }
  | { status: "failed"; channelId: string; error: string };

type DefaultLine = { id: string; settings: { status?: string; country?: unknown } | null };

/**
 * Sends `text` to `phone` (the team member's "WhatsApp number", with or without a +country code) from the account's
 * default WhatsApp (QR) number. Run withService. Never throws; skips (and logs) when there's no number or the default
 * line is missing or down.
 */
export async function sendTeamWhatsApp(
  tx: UserTx,
  input: { subAccountId: string; phone: string | null | undefined; text: string },
  deps: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<TeamWhatsAppResult> {
  const skip = (reason: Extract<TeamWhatsAppResult, { status: "skipped" }>["reason"], detail: string): TeamWhatsAppResult => {
    console.info("team WhatsApp skipped", { subAccountId: input.subAccountId, reason });
    return { status: "skipped", reason, detail };
  };
  const phone = (input.phone ?? "").trim();
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15 || !/^\+?[\d\s().-]+$/.test(phone)) return skip("no_number", "No WhatsApp number on their profile");
  const text = input.text.trim().slice(0, 4000);
  if (!text) return skip("empty", "The message was empty");
  if (!workerConfig(deps.env ?? process.env)) return skip("not_configured", "WhatsApp (QR) isn't set up");
  const [line] = await tx.execute<DefaultLine>(sql`select id, settings from app.get_messaging_channel(null, ${input.subAccountId}::uuid, 'whatsapp_qr')`);
  if (!line) return skip("no_line", "No WhatsApp (QR) number is linked");
  if (line.settings?.status !== "connected") return skip("line_down", "The default WhatsApp (QR) number isn't connected");
  try {
    const to = phone.startsWith("+") ? `+${digits}` : qrRecipient(phone, line.settings?.country);
    const { id } = await workerClient(deps.fetch, deps.env).send(line.id, to, text);
    return { status: "sent", channelId: line.id, providerId: id };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    console.error("team WhatsApp failed", { subAccountId: input.subAccountId, error: message.slice(0, 200) });
    return { status: "failed", channelId: line.id, error: message.slice(0, 300) || "Sending failed" };
  }
}
