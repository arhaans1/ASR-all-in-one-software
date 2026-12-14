import { canSendEmail, listChannels } from "@asr/core";
import type { UserTx } from "@asr/db";

/** A WhatsApp (QR) number counts once a phone has been linked (it may be reconnecting). */
export const qrUsable = (ch: { address: string; settings: unknown }) => {
  const status = (ch.settings as { status?: string } | null)?.status;
  return status === "connected" || (status === "connecting" && ch.address.startsWith("+"));
};

/**
 * The channels a message can go out on (the inbox's "Send as" and the contact page's composer): connected channels,
 * plus email when built-in email is on (it has no channel row). Read as the person (RLS).
 */
export async function sendableChannels(tx: UserTx, subAccountId: string): Promise<string[]> {
  const all = await listChannels(tx, subAccountId);
  const kinds: string[] = all.filter((ch) => ch.kind !== "whatsapp_qr" || qrUsable(ch)).map((ch) => ch.kind);
  const email = await canSendEmail(tx, subAccountId, all);
  return email ? [...new Set([...kinds, "email"])] : kinds.filter((k) => k !== "email");
}
