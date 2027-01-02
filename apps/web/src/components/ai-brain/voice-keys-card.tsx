"use client";

import { VOICE_PROVIDER_KEYS, VOICE_PROVIDERS, type VoiceKeyInfo } from "@asr/core/ai-brain-client";
import { AI_PROVIDER_KEYS, AI_PROVIDERS } from "@asr/core/ai-providers";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, SelectField } from "@/components/ui";
import { VoicePicker } from "./voice-picker";
import { removeVoiceKeyAction, saveVoiceKeyAction, useVoiceKeyAction as putInUseAction } from "./actions";

/** Voice AI accounts: the provider bills whoever owns the key. One is in use at a time. */
export function VoiceKeysCard({ owner, keys, minds }: { owner: { agencyId: string; subAccountId: string | null }; keys: VoiceKeyInfo[]; /** AI connections with a key saved. */ minds: string[] }) {
  return (
    <Card id="voice">
      <CardHeader
        title="Voice provider"
        description={
          owner.subAccountId
            ? "Calls use your agency's voice AI unless you connect your own here. The provider bills whoever owns the key. Keys are encrypted and never shown again."
            : "Connect your own voice AI account. For the most natural Hinglish, start with Sarvam AI or ElevenLabs: they can also do only the speaking and listening while your own AI does the thinking. The provider bills you directly for the minutes; we don't charge for them. Keys are encrypted and never shown again."
        }
      />
      <CardBody className="grid items-start gap-4 lg:grid-cols-2">
        {VOICE_PROVIDER_KEYS.map((p) => {
          const info = VOICE_PROVIDERS[p];
          const saved = keys.find((k) => k.provider === p);
          return (
            <section key={p} className="space-y-4 rounded-lg border border-line p-4" aria-label={info.label} data-voice-provider={p}>
              <div>
                <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                  {info.label} {saved ? <Badge tone={saved.inUse ? "success" : "neutral"}>{saved.inUse ? "In use" : "Connected"}</Badge> : info.accountVoices ? <Badge tone="brand">Recommended</Badge> : null}
                </h3>
                <p className="mt-1 text-xs text-muted">{info.about}</p>
                <p className="mt-1 text-xs text-muted">
                  {saved ? (
                    `Key ending …${saved.keyHint}`
                  ) : (
                    <>
                      Get a key at{" "}
                      <a href={info.keyUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                        {new URL(info.keyUrl).host}
                      </a>
                    </>
                  )}
                </p>
              </div>
              <ActionForm action={saveVoiceKeyAction.bind(null, owner)} className="space-y-3" key={saved?.keyHint ?? "new"}>
                <input type="hidden" name="provider" value={p} />
                <SelectField id={`${p}-voice-model`} label="Model" aria-label={`${info.label} model`} name="model" defaultValue={saved?.model || info.models[0]!.id}>
                  {info.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {saved?.model && !info.models.some((m) => m.id === saved.model) ? <option value={saved.model}>{saved.model}</option> : null}
                </SelectField>
                {info.ownMind ? (
                  <SelectField
                    id={`${p}-voice-mind`}
                    label="Who does the thinking"
                    aria-label={`${info.label}: who does the thinking`}
                    name="mind"
                    defaultValue={saved?.mind ? `${saved.mind}:${saved.mindModel}` : ""}
                  >
                    <option value="">{info.ownMind}</option>
                    {AI_PROVIDER_KEYS.map((a) => (
                      <optgroup key={a} label={`${AI_PROVIDERS[a].label}${minds.includes(a) ? "" : " – no key yet"}`}>
                        <option value={`${a}:`}>{`${AI_PROVIDERS[a].label.split(" (")[0]}: the model set on that key`}</option>
                        {AI_PROVIDERS[a].models.map((m) => (
                          <option key={m.id} value={`${a}:${m.id}`}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </SelectField>
                ) : null}
                {saved?.mind && !minds.includes(saved.mind) ? <p className="text-xs text-warning">{`${AI_PROVIDERS[saved.mind as keyof typeof AI_PROVIDERS]?.label ?? "That AI"} has no key yet. Add it under AI settings before the first call.`}</p> : null}
                {info.voices.length ? (
                  <SelectField id={`${p}-voice-voice`} label="Voice" aria-label={`${info.label} voice`} name="voice" key={saved?.voice} defaultValue={saved?.voice || info.defaultVoice}>
                    {saved?.voice && !info.voices.some((v) => v.id === saved.voice) ? <option value={saved.voice}>{`Your own voice (${saved.voice})`}</option> : null}
                    {info.voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </SelectField>
                ) : (
                  <Field id={`${p}-voice-voice`} label="Voice ID" aria-label={`${info.label} voice ID`} name="voice" key={saved?.voice} defaultValue={saved?.voice} placeholder={saved ? "Pick one below, or paste an ID" : "Save the key, then pick one"} />
                )}
                <Field
                  id={`${p}-voice-key`}
                  label={saved ? "Replace key" : "API key"}
                  aria-label={`${info.label} ${saved ? "replacement key" : "API key"}`}
                  hint={saved ? "leave blank to keep it" : undefined}
                  name="apiKey"
                  type="password"
                  autoComplete="off"
                  required={!saved}
                  placeholder={info.keyHint}
                />
                <SubmitButton size="sm" aria-label={`Save ${info.label}`}>
                  Save
                </SubmitButton>
              </ActionForm>
              {saved && info.accountVoices && !saved.voice && !info.defaultVoice ? <p className="text-xs text-warning">Pick a voice before the first call.</p> : null}
              {saved ? (
                <div className="flex flex-wrap gap-2">
                  {info.accountVoices ? <VoicePicker owner={owner} provider={p} current={saved.voice} /> : null}
                  {saved.inUse ? null : (
                    <ActionForm action={putInUseAction.bind(null, owner, p)} successMessage={`Calls now use ${info.label}.`}>
                      <SubmitButton size="sm" variant="secondary" aria-label={`Use ${info.label} for calls`}>
                        Use for calls
                      </SubmitButton>
                    </ActionForm>
                  )}
                  <ActionForm action={removeVoiceKeyAction.bind(null, owner, p)} successMessage={`${info.label} removed.`}>
                    <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${info.label} key`} confirm={`Remove the ${info.label} key? Calls that use it stop working.`}>
                      Remove key
                    </SubmitButton>
                  </ActionForm>
                </div>
              ) : null}
              <p className="rounded-lg bg-surface-muted p-2 text-xs text-muted" data-voice-terms={p}>
                {info.disclosure}{" "}
                <a href={info.termsUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                  Their terms
                </a>
                .{" "}
                {owner.subAccountId ? (
                  "Your agency writes what callers are told, in its own AI → AI agents → Who it is → Call notice."
                ) : (
                  <>
                    Write it in{" "}
                    <a href="#persona" className="text-brand hover:underline">
                      Call notice
                    </a>{" "}
                    above.
                  </>
                )}
              </p>
            </section>
          );
        })}
      </CardBody>
    </Card>
  );
}
