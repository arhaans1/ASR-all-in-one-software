import { acceptVoiceCall, beatVoiceCall, connectVoiceCall, endVoiceCall, getBrain, getVoiceAgentCard, myVoiceCall, runVoiceTool, startVoiceCall, UserFacingError, voiceLinesInput, voiceTransport, type VoiceCallStart } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { voiceActions } from "@/lib/agents/tools";
import { appUrl } from "@/lib/app-url";
import { after } from "next/server";
import { z } from "zod";
import { busyAs503 } from "@/lib/database-busy";
import { asUser, requireUser } from "@/lib/session";
import { kickVoiceRun } from "@/lib/voice-run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const input = z.discriminatedUnion("op", [
  /** A client's call (subAccountId) or the agency's own test (agencyId). */
  z.object({ op: z.literal("start"), subAccountId: z.uuid().nullable(), agencyId: z.uuid().nullable() }),
  /** They answered a call it made, here. */
  z.object({ op: z.literal("accept"), callId: z.uuid() }),
  z.object({ op: z.literal("connect"), callId: z.uuid(), sdp: z.string().max(60_000).nullable() }),
  z.object({ op: z.literal("beat"), callId: z.uuid(), lines: voiceLinesInput }),
  z.object({ op: z.literal("tool"), callId: z.uuid(), name: z.string().max(80), args: z.record(z.string().max(80), z.unknown()) }),
  z.object({ op: z.literal("end"), callId: z.uuid(), reason: z.enum(["hung_up", "agent", "time_limit", "failed", "left"]), lines: voiceLinesInput }),
]);

/**
 * A call with the voice Account Manager (docs/VOICE-AGENT.md), from the page that's on it. Everything runs as the
 * signed-in person on their own live call (app.voice_call_mine checks it at every step); the provider's key is read only
 * after that, on the server. Same-origin requests only.
 */
export const POST = busyAs503(async (request: Request) => {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return new Response("Bad request", { status: 400 });
  const i = body.data;
  const json = (v: unknown) => Response.json(v, { headers: { "cache-control": "private, no-store" } });
  const service = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  try {
    const user = await requireUser();
    if (i.op === "start" || i.op === "accept") {
      const started = await asUser(async (tx) => {
        if (i.op === "accept") {
          const ok = await acceptVoiceCall(tx, i.callId);
          const c = ok ? await myVoiceCall(tx, i.callId) : null;
          const card = c?.subAccountId ? await getVoiceAgentCard(tx, c.subAccountId) : null;
          if (!c || !card) throw new UserFacingError("That call has ended.");
          return { c, card };
        }
        const card = i.subAccountId ? await getVoiceAgentCard(tx, i.subAccountId) : null;
        if (i.subAccountId && !card) throw new UserFacingError("Your Account Manager isn't available right now.");
        const callId = await startVoiceCall(tx, { agencyId: i.subAccountId ? null : i.agencyId, subAccountId: i.subAccountId });
        const c = (await myVoiceCall(tx, callId))!;
        const s = card ? null : (await getBrain(tx, { agencyId: c.agencyId, subAccountId: null })).settings;
        return { c, card: card ?? { name: s!.displayName || "Account Manager", avatar: s!.avatarUrl, notice: s!.callNotice } };
      });
      const transport = await service((tx) => voiceTransport(tx, started.c.agencyId, started.c.subAccountId));
      if (!transport) {
        await asUser((tx) => endVoiceCall(tx, started.c.id, "failed"));
        throw new UserFacingError("Connect a voice provider first: add its API key under Voice provider and press Use this one.");
      }
      return json({ callId: started.c.id, transport, maxSeconds: started.c.maxSeconds, ...started.card, record: started.c.direction !== "test" } satisfies VoiceCallStart);
    }
    if (i.op === "connect") return json(await connectVoiceCall({ asPerson: asUser, service, userId: user.sub, actions: true }, i));
    if (i.op === "beat") return json({ on: await asUser((tx) => beatVoiceCall(tx, i.callId, i.lines)) });
    if (i.op === "tool") return json(await runVoiceTool({ asPerson: asUser, service, userId: user.sub, actions: voiceActions(user, await appUrl()) }, i));
    await asUser(async (tx) => {
      if (i.lines.length) await beatVoiceCall(tx, i.callId, i.lines);
      await endVoiceCall(tx, i.callId, i.reason);
    });
    after(() => kickVoiceRun());
    return json({ ok: true });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 403 });
    throw error;
  }
});
