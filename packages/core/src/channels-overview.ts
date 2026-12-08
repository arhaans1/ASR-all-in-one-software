/**
 * A client account's messaging channels and whether each works, for people and AI tools: built-in or SMTP
 * email, WhatsApp (official API), WhatsApp (QR) numbers, a connected mailbox (IMAP) and the website chat.
 * Only what the Channels page shows: never passwords, tokens, app secrets or webhook verify tokens.
 */
import type { UserTx } from "@asr/db";
import { chatWidgetSettings } from "./chat-widget";
import { listChannels } from "./conversations";
import { emailSendingOverview } from "./email-service";
import { listWhatsAppQrNumbers } from "./whatsapp-qr";

type Status = "connected" | "needs_attention" | "pending" | "not_connected";

export async function messagingChannelsOverview(tx: UserTx, subAccountId: string) {
  const [channels, email, qr] = [await listChannels(tx, subAccountId), await emailSendingOverview(tx, subAccountId), await listWhatsAppQrNumbers(tx, subAccountId)];
  const one = (kind: string) => channels.find((c) => c.kind === kind);
  const smtp = one("email");
  const wa = one("whatsapp");
  const imap = one("imap");
  const chat = one("chat");
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const waSettings = (wa?.settings ?? {}) as Record<string, unknown>;
  const waPending = waSettings.mode === "embedded" && waSettings.registration === "pending";
  const status = (c: { lastError: string | null } | undefined, pending = false): Status => (!c ? "not_connected" : pending ? "pending" : c.lastError ? "needs_attention" : "connected");
  const builtinStatus: Status = email.pausedAt ? "needs_attention" : email.builtinReady ? "connected" : "pending";
  return {
    email: {
      provider: email.provider,
      status: email.provider === "builtin_ses" ? builtinStatus : status(smtp),
      sendingFrom: email.sendingFrom,
      usingOwnDomain: email.usingOwnDomain,
      paused: !!email.pausedAt,
      pauseReason: email.pauseReason,
      domains: email.domains.map((d) => ({ id: d.id, domain: d.domain, status: d.status, inUse: d.inUse })),
      smtp: smtp ? { address: smtp.address, status: status(smtp), problem: smtp.lastError } : null,
    },
    whatsapp: wa
      ? {
          status: status(wa, waPending),
          phone: wa.address,
          displayName: wa.displayName,
          setup: waSettings.mode === "embedded" ? "embedded_signup" : "manual",
          businessAccountId: str(waSettings.wabaId),
          registration: str(waSettings.registration),
          problem: wa.lastError ?? str(waSettings.registrationError),
        }
      : { status: "not_connected" as Status },
    whatsappQr: qr.map((n) => ({ id: n.id, phone: n.phone, owner: n.ownerName, status: n.status, isDefault: n.isDefault, problem: n.lastError })),
    mailbox: imap ? { status: status(imap), address: imap.address, lastSyncAt: str((imap.settings as Record<string, unknown>).lastSyncAt), problem: imap.lastError } : { status: "not_connected" as Status },
    chatWidget: chat ? { status: chatWidgetSettings(chat.settings as Record<string, unknown>).enabled ? ("connected" as Status) : ("not_connected" as Status) } : { status: "not_connected" as Status },
  };
}
