// TEMPORARY (removed before merge): one real send through Amazon SES from a preview deployment, to the
// SES mailbox simulator (no real inbox, no effect on reputation). Not available in production.
import { sesApi, sesConfig, sharedEmailDomain } from "@asr/core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (process.env.VERCEL_ENV === "production") return new Response("Not found", { status: 404 });
  const cfg = sesConfig();
  if (!cfg) return Response.json({ ok: false, error: "AWS_SES_* not set" });
  const to = new URL(request.url).searchParams.get("to") === "bounce" ? "bounce@simulator.amazonses.com" : "success@simulator.amazonses.com";
  try {
    const r = await sesApi(cfg).send({
      from: `"ASR self-test" <selftest@${sharedEmailDomain()}>`,
      to,
      subject: `SES self-test ${new Date().toISOString()}`,
      text: "Self-test from a preview deployment.",
      tags: { kind: "test" },
      configurationSet: cfg.configurationSet,
    });
    return Response.json({ ok: true, region: cfg.region, to, from: `selftest@${sharedEmailDomain()}`, messageId: r.messageId, configurationSet: cfg.configurationSet });
  } catch (error) {
    return Response.json({ ok: false, region: cfg.region, error: (error as Error).message });
  }
}
