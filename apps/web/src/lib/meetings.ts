import "server-only";
import { meetingBotSecret, r2Client, r2Config, type R2Client } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import { appUrl } from "./app-url";
import { busyAs503 } from "./database-busy";

export const serviceRun = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);

/** Starts transcribing finished meetings now (the minute tick picks up anything left). */
export async function kickMeetings() {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  await fetch(`${await appUrl()}/api/meetings/run`, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(1500) }).catch(() => undefined);
}

export function bearerOk(request: Request, secret: string | null | undefined): boolean {
  if (!secret) return false;
  const got = Buffer.from((request.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * A route only the notetaker's server calls (docs/NOTETAKER.md "The bot's API"): its shared secret first, then the body's
 * shape. Without MEETING_BOT_SECRET or R2 the answer is a plain 503 the bot waits on.
 */
export function botRoute<S extends z.ZodType>(schema: S, handle: (input: z.output<S>, r2: R2Client) => Promise<Response>) {
  return busyAs503(async (request: Request) => {
    const secret = meetingBotSecret();
    if (!secret) return Response.json({ error: "not_set_up", needs: "MEETING_BOT_SECRET" }, { status: 503 });
    if (!bearerOk(request, secret)) return new Response("Unauthorized", { status: 401 });
    const cfg = r2Config();
    if (!cfg) return Response.json({ error: "not_set_up", needs: "R2" }, { status: 503 });
    const input = schema.safeParse(await request.json().catch(() => null));
    if (!input.success) return Response.json({ error: "bad_request", fields: input.error.issues.map((i) => i.path.join(".")).slice(0, 10) }, { status: 400 });
    return handle(input.data, r2Client(cfg));
  });
}
