"use client";

import { VOICE_PROVIDERS, type SavedAiKey, type VoiceKeyInfo, type VoiceProvider } from "@asr/core/ai-brain-client";
import { useState } from "react";
import { Checkbox, Field } from "@/components/ui";

/** The key of a voice provider: the one already saved in AI settings when there is one (picked by default), or pasted here. */
export function VoiceKeyField({ provider, saved, fromSettings, whose }: { provider: VoiceProvider; saved?: VoiceKeyInfo; fromSettings?: SavedAiKey; whose: string }) {
  const info = VOICE_PROVIDERS[provider];
  const [useSaved, setUseSaved] = useState(!saved || saved.savedKey);
  const on = Boolean(fromSettings) && useSaved;
  // A key pasted here can stay; the saved one can't once it's unticked.
  const keeps = saved && !saved.savedKey;
  return (
    <>
      {fromSettings ? <Checkbox name="savedKey" label={`Use ${whose} saved ${info.label.split(" ")[0]} key (…${fromSettings.keyHint})`} checked={on} onChange={(e) => setUseSaved(e.target.checked)} /> : null}
      {on ? (
        <p className="text-xs text-muted">It&apos;s the key from AI settings. Replace or remove it there and calls follow.</p>
      ) : (
        <Field
          id={`${provider}-voice-key`}
          label={keeps ? "Replace key" : "API key"}
          aria-label={`${info.label} ${keeps ? "replacement key" : "API key"}`}
          hint={keeps ? "leave blank to keep it" : undefined}
          name="apiKey"
          type="password"
          autoComplete="off"
          required={!keeps}
          placeholder={info.keyHint}
        />
      )}
    </>
  );
}
