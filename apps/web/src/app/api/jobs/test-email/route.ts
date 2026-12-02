import { sendPlatformEmail } from "@asr/core";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  return !!secret && got.length === secret.length && timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

/**
 * Operator check of platform email (Resend), with the scheduler's secret. Sends only to Resend's
 * test inboxes (…@resend.dev), so it can't be used to email anyone else.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { to?: unknown };
  const to = typeof body.to === "string" && /^[a-z0-9+._-]+@resend\.dev$/i.test(body.to) ? body.to : "delivered@resend.dev";
  try {
    const id = await sendPlatformEmail({ to, subject: "ASR All-in-One: platform email check", text: "Resend is set up for platform emails." });
    return Response.json(id ? { ok: true, id, from: process.env.EMAIL_FROM ?? null } : { ok: false, error: "RESEND_API_KEY is not set" }, { status: id ? 200 : 503 });
  } catch (error) {
    return Response.json({ ok: false, error: (error as Error).message.slice(0, 300) }, { status: 502 });
  }
}
