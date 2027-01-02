import type { BrainLanguage, VoiceProvider } from "../ai-brain-client";
import { UserFacingError } from "../errors";
import type { VoiceConnect, VoiceToolSpec, VoiceTransport } from "../voice-agent-client";

/**
 * One voice provider (docs/VOICE-AGENT.md "Providers"). Another one, or a phone line later, is one
 * more adapter here and one browser client; calls, tools, limits, transcripts and recordings don't change.
 */
export type VoiceSession = {
  key: string;
  model: string;
  voice: string;
  language: BrainLanguage;
  /** Who it is, the rules and the training: the same for every call on this key. */
  training: string;
  /** This caller's own: who they are and what's going on in their account. */
  context: string;
  firstLine: string;
  tools: VoiceToolSpec[];
  maxSeconds: number;
  /** A stand-in for the person's id, for the provider's abuse checks. */
  caller: string;
  /** The page's WebRTC offer. */
  sdp: string | null;
  /** Kept with the key (an agent made at the provider), and how to change it. */
  ref: Record<string, string>;
  saveRef: (ref: Record<string, string>) => Promise<void>;
};
export type VoiceAdapter = {
  transport: VoiceTransport;
  open(s: VoiceSession, f: typeof fetch): Promise<{ connect: VoiceConnect; ref: string | null }>;
  /** Ends the call at the provider too, so a page that went away doesn't keep costing. */
  hangUp?(key: string, ref: string, f: typeof fetch): Promise<void>;
};

const LABEL: Record<VoiceProvider, string> = { sarvam: "Sarvam AI", elevenlabs: "ElevenLabs", gemini: "Google Gemini", openai: "OpenAI", xai: "xAI" };
/** Something the agency can act on; clients only hear that the call didn't connect. */
export class VoiceProviderError extends UserFacingError {}

export async function ask(provider: VoiceProvider, f: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const label = LABEL[provider];
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(init.signal ? [init.signal] : [])]) });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new VoiceProviderError(`${label} didn't answer in time. Please try again.`);
  }
  if (res.ok) return res;
  const detail = (await res.text().catch(() => "")).slice(0, 300);
  console.error("voice provider refused", provider, res.status, detail);
  if (res.status === 401 || res.status === 403) throw new VoiceProviderError(`${label} refused the key. Check it, and that it may use voice, in Agency → AI settings → AI agents.`);
  if (res.status === 402 || /quota|insufficient|credit/i.test(detail)) throw new VoiceProviderError(`The ${label} account is out of credit. Top it up there and try again.`);
  if (res.status === 429) throw new VoiceProviderError(`${label} says too many calls are on at once for this account. Try again shortly.`);
  if (res.status >= 500) throw new VoiceProviderError(`${label} is having trouble right now. Try again in a minute.`);
  throw new VoiceProviderError(`${label} couldn't start the call. Check the model and voice in Agency → AI settings → AI agents.`);
}

export const wholePrompt = (s: VoiceSession) => `${s.training}\n\n# This call\n${s.context}`;
