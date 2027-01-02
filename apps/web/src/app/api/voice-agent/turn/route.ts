import { runVoiceTurn, VOICE_TURN_MAX_BYTES, type VoiceTurnEvent } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { z } from "zod";
import { voiceActions } from "@/lib/agents/tools";
import { appUrl } from "@/lib/app-url";
import { busyAs503 } from "@/lib/database-busy";
import { asUser, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const input = z.object({
  callId: z.uuid(),
  lines: z.array(z.object({ who: z.enum(["agent", "person"]), text: z.string().max(4000) })).max(60),
  hint: z.string().max(500),
  cut: z.boolean(),
});

/**
 * Mixed mode: one turn of the signed-in person's own live call (docs/VOICE-AGENT.md "Mixed mode"). In: what they said, as
 * sound. Out, as it's made: what was heard, the answer's sentences and their sound, one line of JSON each. The sound is
 * passed on, never kept. Hanging up or speaking over it aborts the request, and with it everything it started.
 */
export const POST = busyAs503(async (request: Request) => {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response("Forbidden", { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > VOICE_TURN_MAX_BYTES + 400_000) return new Response("Too long", { status: 413 });
  const user = await requireUser();
  const form = await request.formData().catch(() => null);
  let meta: unknown = null;
  try {
    meta = JSON.parse(String(form?.get("turn") ?? ""));
  } catch {}
  const body = input.safeParse(meta);
  const sound = form?.get("audio");
  if (!body.success || (sound && (!(sound instanceof Blob) || sound.size > VOICE_TURN_MAX_BYTES))) return new Response("Bad request", { status: 400 });
  const audio = sound instanceof Blob ? new Uint8Array(await sound.arrayBuffer()) : null;

  const origin = await appUrl();
  const stop = new AbortController();
  request.signal.addEventListener("abort", () => stop.abort());
  const text = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      const emit = (e: VoiceTurnEvent) => {
        if (!stop.signal.aborted) out.enqueue(text.encode(`${JSON.stringify(e)}\n`));
      };
      await runVoiceTurn({ asPerson: asUser, service: <T,>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn), userId: user.sub, actions: voiceActions(user, origin) }, { ...body.data, audio }, emit, stop.signal);
      if (!stop.signal.aborted) out.close();
    },
    cancel: () => stop.abort(),
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store, no-transform", "x-accel-buffering": "no" } });
});
