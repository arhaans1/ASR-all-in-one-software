import "server-only";
import { appUrl } from "./app-url";

/** Starts the AI job runner now (it keeps going on its own; the minute tick picks up anything left). */
export async function kickAiJobs() {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  await fetch(`${await appUrl()}/api/ai/jobs/run`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(1500) }).catch(() => undefined);
}
