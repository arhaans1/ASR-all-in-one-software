import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import type { BrainLanguage } from "./ai-brain-client";
import { VOICE_PROVIDERS } from "./ai-brain-client";
import { createChatClient, openAiClient, type AiChatClient, type AiChatMessage } from "./ai-chat";
import { AI_PROVIDERS, type AiProvider } from "./ai-providers";
import { call } from "./comm-rpc";
import { UserFacingError } from "./errors";
import { myVoiceCall, runVoiceTool, type SealedVoiceKey } from "./voice-agent";
import { voiceToolSpecs, type AgentActions } from "./voice-tools";
import { VOICE_TURN_MAX_SECONDS, type VoiceHandOff, type VoiceLine, type VoiceTurnEvent } from "./voice-agent-client";
import { VoiceProviderError } from "./voice/adapter";
import { SPEECH, type SpeechProvider, type SpeechSession } from "./voice/speech";

/**
 * Mixed mode (docs/VOICE-AGENT.md "Mixed mode"): one provider hears and speaks, another model (or Sarvam's own) thinks. The
 * page hands in what the person said; this writes it down, thinks, uses tools, and speaks sentence by sentence as the
 * answer is written, so the voice starts well before the answer is finished. All keys stay on the server.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
/** What the agent was told when the call opened, kept with the call until it ends. */
export type TurnSession = { prompt: string; first: string; language: BrainLanguage };
type Loaded = { session: TurnSession; direction: "inbound" | "outbound" | "test"; provider: string; key: SealedVoiceKey | null };

export const VOICE_TURN_MAX_BYTES = VOICE_TURN_MAX_SECONDS * 32_000;
const MAX_SPOKEN = 1200;
const MAX_ROUNDS = 6;
const TURN_MS = 50_000;

const SPOKEN_RULES = `# How your words are spoken
A voice reads your answer out exactly as you write it, so write only what should be heard: plain sentences, no lists, markdown, emoji, brackets or stage directions.
- Write Hindi words in Devanagari and English words in English letters, mixed the way people really speak: "आपका campaign अच्छा चल रहा है, CPL भी कम हुआ है."
- Write numbers, dates and money as spoken words.
- Start with a short sentence, so they hear you at once. If a tool may take a moment, say a word or two first ("एक second, देखते हैं").
- What they said was written down by a machine. If a word looks wrong, go by what makes sense, and ask when it matters.`;

const AGAIN: Record<BrainLanguage, string> = { hinglish: "Sorry, एक बार फिर से बोलेंगे?", hindi: "माफ़ कीजिए, एक बार फिर से बोलेंगे?", english: "Sorry, could you say that once more?" };

const connecting = (l: BrainLanguage, name: string) => (l === "english" ? `One moment, I'm connecting you to ${name}.` : l === "hindi" ? `एक मिनट, आपकी बात ${name} से करवाते हैं.` : `एक second, आपको ${name} से connect करते हैं.`);

/** Cuts an answer into sentences while it's being written. */
export function sentenceSplitter(onSentence: (text: string) => void) {
  let rest = "";
  const give = (raw: string) => {
    const text = raw.replace(/[*_#`]+/g, "").replace(/\s+/g, " ").trim();
    if (/[\p{L}\p{N}]/u.test(text)) onSentence(text);
  };
  return {
    add(delta: string) {
      rest += delta;
      for (;;) {
        // An end mark counts once something follows it ("2.5", "Rs. 500" and "..." stay whole); very long ones break at a comma.
        const end = /(?:[.!?…]+["')]*\s+(?=\S)|।\s*|\n+)/gu;
        let at = -1;
        for (let m = end.exec(rest); m; m = end.exec(rest)) {
          if (/(?:^|\s)(?:rs|mr|mrs|ms|dr|no|st)\.\s*$/i.test(rest.slice(0, m.index + m[0].length))) continue;
          if (m.index >= 2) {
            at = m.index + m[0].length;
            break;
          }
        }
        if (at < 0 && rest.length > 160) at = rest.lastIndexOf(", ", 160) + 2 || -1;
        if (at <= 1) return;
        give(rest.slice(0, at));
        rest = rest.slice(at);
      }
    },
    end() {
      give(rest);
      rest = "";
    },
  };
}

/** The call so far as a chat: the person's lines and the agent's, ending with what they just said. */
export function turnMessages(lines: Pick<VoiceLine, "who" | "text">[], now: string): AiChatMessage[] {
  const out: AiChatMessage[] = [{ role: "user", text: "(The call just connected.)" }];
  for (const l of [...lines.filter((x) => x.text).slice(-60), { who: "person" as const, text: now }]) {
    const last = out.at(-1)!;
    if (l.who === "person" && last.role === "user") last.text += `\n${l.text}`;
    else if (l.who === "agent" && last.role === "assistant") last.text += ` ${l.text}`;
    else out.push(l.who === "person" ? { role: "user", text: l.text } : { role: "assistant", text: l.text, toolCalls: [] });
  }
  return out;
}

function thinker(key: SealedVoiceKey): AiChatClient {
  if (!key.mind) return openAiClient({ provider: "sarvam", model: "sarvam-105b-conversations", apiKey: decryptSecret(key.sealed) });
  const provider = key.mind as AiProvider;
  if (!key.mind_key) throw new VoiceProviderError(`Add your ${AI_PROVIDERS[provider]?.label ?? "AI"} key under AI settings first: it does the thinking on these calls.`);
  return createChatClient({ provider, model: key.mind_model || key.mind_key.model || AI_PROVIDERS[provider].models[0]!.id, apiKey: decryptSecret(key.mind_key.sealed) });
}

export type VoiceTurnDeps = { asPerson: Run; service: Run; userId: string; fetch?: typeof fetch; client?: (key: SealedVoiceKey) => AiChatClient; actions?: (c: { subAccountId: string }) => AgentActions };
export type VoiceTurnInput = {
  callId: string;
  /** What they said (16 kHz, 16-bit, mono); null: the call just opened, say the first line. */
  audio: Uint8Array | null;
  lines: Pick<VoiceLine, "who" | "text">[];
  /** Something the agent should know now, like the time running out. */
  hint: string;
  /** They spoke over the agent. */
  cut: boolean;
};

/** One turn of the person's own live call. Never throws: what went wrong is the last event. */
export async function runVoiceTurn(deps: VoiceTurnDeps, input: VoiceTurnInput, emit: (e: VoiceTurnEvent) => void, hungUp: AbortSignal): Promise<void> {
  const f = deps.fetch ?? fetch;
  const signal = AbortSignal.any([hungUp, AbortSignal.timeout(TURN_MS)]);
  let test = false;
  try {
    const [mine, loaded, did] = await Promise.all([
      deps.asPerson((tx) => myVoiceCall(tx, input.callId)),
      deps.service((tx) => call<Loaded | null>(tx, sql`select app.voice_turn_load(${input.callId}::uuid, ${deps.userId}::uuid) as v`)),
      deps.service((tx) => call<string[]>(tx, sql`select app.voice_call_done(${input.callId}::uuid, ${deps.userId}::uuid) as v`)),
    ]);
    if (!mine || mine.status !== "active" || !loaded) throw new UserFacingError("This call is over. Please call again.");
    test = loaded.direction === "test";
    const key = loaded.key;
    if (!key || key.provider !== loaded.provider || !(key.provider in SPEECH)) throw new VoiceProviderError("The voice provider was changed during this call. Please call again.");
    const info = VOICE_PROVIDERS[key.provider];
    const speech = SPEECH[key.provider as SpeechProvider];
    const s: SpeechSession = { key: decryptSecret(key.sealed), model: key.model || info.models[0]!.id, voice: key.voice || info.defaultVoice, language: loaded.session.language };

    // Speaking: the next sentence is already on its way while one plays, but they're handed over in order.
    const done: Promise<void>[] = [];
    let spoken = 0;
    const say = (text: string) => {
      if (spoken >= MAX_SPOKEN) return;
      spoken += text.length;
      const i = done.length;
      const sound = (done[i - 2] ?? Promise.resolve()).then(() => speech.speak(s, text, signal, f));
      sound.catch(() => undefined);
      const job = (done[i - 1] ?? Promise.resolve()).then(async () => {
        const stream = await sound;
        emit({ t: "say", text });
        let odd: number | null = null;
        for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();
          // Samples are two bytes: a chunk may end in the middle of one.
          const bytes: Uint8Array = odd === null ? chunk : new Uint8Array([odd, ...chunk]);
          odd = bytes.length % 2 ? bytes[bytes.length - 1]! : null;
          const whole = bytes.subarray(0, bytes.length - (odd === null ? 0 : 1));
          if (whole.length) emit({ t: "audio", d: Buffer.from(whole).toString("base64") });
        }
      });
      job.catch(() => undefined);
      done.push(job);
    };

    if (!input.audio) {
      say(loaded.session.first);
      return await done[0];
    }

    const heard = await speech.hear(s, input.audio, signal, f);
    emit({ t: "heard", text: heard });
    // A cough or a door: nothing to answer, unless it stopped the agent in the middle of a sentence.
    if (!/[\p{L}\p{N}]/u.test(heard) && !input.cut) return;
    const messages = turnMessages(input.lines, [heard || "(A sound, no clear words. Carry on briefly from where you stopped.)", input.hint ? `(Note from the app, not from them: ${input.hint})` : ""].filter(Boolean).join("\n"));
    const client = (deps.client ?? thinker)(key);
    const tools = voiceToolSpecs(!!deps.actions);
    // Each answer is a new request: what its tools did earlier on this call isn't in the lines.
    const system = [loaded.session.prompt, SPOKEN_RULES, did.length ? `# Already done on this call\n${did.map((d) => `- ${d}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
    let bye = false;
    let handOff: VoiceHandOff | null = null;
    for (let round = 0; round < MAX_ROUNDS && !bye; round++) {
      const cut = sentenceSplitter(say);
      const r = await client.chat({ system, messages, tools, onText: (d) => cut.add(d), signal, maxTokens: 1500, quick: true }).catch((error: unknown) => {
        throw signal.aborted || error instanceof UserFacingError ? error : sarvamRefusal(error, key);
      });
      cut.end();
      messages.push(r.message);
      if (r.stop !== "tool_use" || !r.message.toolCalls.length) break;
      const results = [];
      for (const t of r.message.toolCalls) {
        const answer = await runVoiceTool(deps, { callId: input.callId, name: t.name, args: t.args });
        bye ||= !!answer.end;
        handOff = answer.handOff ?? handOff;
        results.push({ id: t.id, name: t.name, content: answer.text, isError: !answer.ok });
      }
      messages.push({ role: "tool", results });
    }
    if (!done.length) {
      if (handOff) say(connecting(s.language, handOff.name));
      else if (!bye) say(AGAIN[s.language]);
    }
    await done.at(-1);
    if (handOff) emit({ t: "hand_off", to: handOff });
    else if (bye) emit({ t: "bye" });
  } catch (error) {
    if (hungUp.aborted) return;
    const known = error instanceof UserFacingError;
    if (!known) console.error("voice turn failed", input.callId, error instanceof Error ? error.message : "error");
    emit({ t: "error", message: known && test ? error.message : "The call was cut off. Please try again." });
  }
}

/** Sarvam thinking for itself: its chat errors come without our wording. */
function sarvamRefusal(error: unknown, key: SealedVoiceKey): unknown {
  const status = (error as { status?: number }).status;
  if (key.mind || !status) return error;
  console.error("sarvam chat refused", status);
  if (status === 401 || status === 403) return new VoiceProviderError("Sarvam AI refused the key. Check it in Agency → AI settings → AI agents.");
  if (status === 402 || status === 429) return new VoiceProviderError("The Sarvam AI account is out of credit or has too many calls on at once.");
  return new VoiceProviderError("Sarvam AI is having trouble right now. Try again in a minute.");
}
