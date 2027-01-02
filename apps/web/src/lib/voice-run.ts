import "server-only";
import { appUrl } from "./app-url";

/** Writes the summaries of calls with the voice Account Manager that just ended (the minute tick picks up anything left). */
export async function kickVoiceRun() {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  await fetch(`${await appUrl()}/api/voice-agent/run`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(1500) }).catch(() => undefined);
}
