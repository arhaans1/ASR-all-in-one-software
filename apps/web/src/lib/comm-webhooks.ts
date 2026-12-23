import "server-only";
import { runCommWebhooks } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";

/**
 * Team Chat webhooks (docs/COMM-HUB.md "Webhooks"): call this right after a new Client Hub / Team Chat message was saved
 * (its transaction finished). They go out once the response is on its way, so posting never waits for a receiver; the
 * every-minute tick sends anything this missed. Never throws.
 */
export function sendCommWebhooksSoon(): void {
  const send = () => runCommWebhooks((fn) => withService(getDatabase(), fn)).then(() => undefined);
  try {
    after(send);
  } catch {
    // Not in a request (after() only works in one): the tick sends them.
  }
}
