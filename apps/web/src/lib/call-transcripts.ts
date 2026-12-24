import "server-only";
import { appUrl } from "./app-url";

/** Starts joining and transcribing finished call recordings now (the minute tick picks up anything left). */
export async function kickCallTranscripts() {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  await fetch(`${await appUrl()}/api/comm-calls/recordings/run`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(1500) }).catch(() => undefined);
}
