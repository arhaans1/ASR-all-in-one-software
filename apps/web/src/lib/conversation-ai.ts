import { runConversationAi } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";

/**
 * AI replies (docs/CONVERSATIONS.md "AI replies"): answers conversations waiting for the AI right after a chat or
 * WhatsApp message arrives (called with `after()`, so the visitor's request isn't held up). The every-minute tick
 * picks up anything left over, and WhatsApp (QR) messages, which arrive through the worker.
 */
export async function kickConversationAi() {
  const db = getDatabase();
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(db, fn);
  await runConversationAi(run, {}, { limit: 5, deadline: Date.now() + 40_000 }).catch((error) =>
    console.error("conversation AI failed", error instanceof Error ? error.message : "error"),
  );
}
