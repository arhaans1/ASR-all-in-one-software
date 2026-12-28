import { sendConversationPushes } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

/**
 * Pushes contacts' messages a webhook just saved (called with `after()`; docs/PUSH.md "Who gets a contact's messages").
 * The every-minute tick sends anything left over, and what arrives through the WhatsApp (QR) worker or a mailbox.
 */
export async function kickConversationPush() {
  await sendConversationPushes((fn) => withService(getDatabase(), fn), { deadline: Date.now() + 20_000 });
}
