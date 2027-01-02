import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { saveVoiceKey } from "./ai-brain";
import { VOICE_PROVIDERS, type ProviderVoice, type VoiceProvider } from "./ai-brain-client";
import type { BrainOwner } from "./ai-brain";
import { call } from "./comm-rpc";
import { UserFacingError } from "./errors";
import { addElevenVoice, SPEECH, type SpeechProvider } from "./voice/speech";

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Deps = { asPerson: Run; service: Run; fetch?: typeof fetch };

/** The saved key, opened on the server only after the person's own right to change it passed. */
async function openKey(deps: Deps, owner: BrainOwner, provider: VoiceProvider): Promise<string> {
  const may = await deps.asPerson((tx) => call<boolean>(tx, sql`select app.ai_voice_key_can_set(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid) as v`));
  if (!may) throw new UserFacingError("You can't change this.");
  const sealed = await deps.service((tx) => call<string | null>(tx, sql`select app.ai_voice_key_sealed(${owner.agencyId}::uuid, ${owner.subAccountId}::uuid, ${provider}) as v`));
  if (!sealed) throw new UserFacingError("Save the API key first.");
  return decryptSecret(sealed);
}

/** The voices of their own account at the provider, cloned ones first, and its public library's Indian ones (or what was searched). */
export async function listProviderVoices(deps: Deps, owner: BrainOwner, provider: VoiceProvider, search = ""): Promise<ProviderVoice[]> {
  if (!VOICE_PROVIDERS[provider]?.accountVoices) return [];
  return SPEECH[provider as SpeechProvider].voices(await openKey(deps, owner, provider), search.trim().slice(0, 80), deps.fetch ?? fetch);
}

/** Calls use this voice from now on; one from the public library is added to their account there first. */
export async function pickProviderVoice(deps: Deps, owner: BrainOwner, provider: VoiceProvider, voice: { id: string; name: string; from: string | null }): Promise<void> {
  const key = await openKey(deps, owner, provider);
  const id = voice.from && provider === "elevenlabs" ? await addElevenVoice(key, { id: voice.id, from: voice.from, name: voice.name }, deps.fetch ?? fetch) : voice.id;
  await deps.asPerson((tx) => saveVoiceKey(tx, owner, { provider, voice: id }));
}
